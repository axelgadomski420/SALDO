#!/usr/bin/env python3
"""ship_saldo_cf.py — deploy SALDO drogą BEZ KART (DEPLOY-BEZ-KART §4 SALDO).

Jeden proces: build OpenNext -> weryfikacja migracji D1 0005 przez
cf_deploy -> upload assetów Workers Assets API (sesja JWT, buckety)
-> PUT workera multipart z bindingami z żywych settings (sekrety
nietknięte) -> weryfikacja na żywo. ZERO wywołań konektora.

Użycie: ship_saldo_cf.py [--skip-build] [--skip-deploy]
"""
import argparse
import base64
import hashlib
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
import uuid

sys.path.insert(0, "/home/hatch/workspace/saldo-deploy")
sys.path.insert(0, "/home/hatch/workspace/saldo-deploy/pylibs")
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
import cf_deploy  # noqa: E402
from blake3 import blake3  # noqa: E402
from dynamic_credentials import add_surrogate_to_request, read_json_response  # noqa: E402

ROOT = "/home/hatch/workspace/saldo"
ACCOUNT = cf_deploy.ACCOUNT
DB = "130c035b-7218-4d1a-8431-cd6f39b8aaab"
SCRIPT = "saldo"
LIVE = "https://saldo.axui.pl"

MIME = {
    ".js": "application/javascript", ".mjs": "application/javascript",
    ".css": "text/css", ".html": "text/html", ".json": "application/json",
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml", ".webp": "image/webp", ".ico": "image/x-icon",
    ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf",
    ".txt": "text/plain", ".xml": "application/xml",
    ".webmanifest": "application/manifest+json",
    ".map": "application/json", ".gif": "image/gif", ".avif": "image/avif",
}


def log(stage, msg):
    print(f"[{stage}] {msg}", flush=True)


def raw_request(method, path, body=None, headers=None, content_type=None):
    req = urllib.request.Request(cf_deploy.BASE + path, method=method, data=body)
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    if content_type:
        req.add_header("Content-Type", content_type)
    try:
        with urllib.request.build_opener(cf_deploy.NoRedirect()).open(req, timeout=300) as r:
            return r.status, read_json_response(r)
    except Exception as e:  # noqa: BLE001
        if isinstance(e, urllib.error.HTTPError):
            try:
                return e.code, read_json_response(e)
            except Exception:
                return e.code, {}
        raise


def apply_d1_migration_0005():
    # Migracja 0005 (document_template_drafts) jest już zastosowana na produkcji
    # od shipu „Stwórz z opisu" (linia ship-magazyn-e1). Tu tylko WERYFIKUJEMY,
    # że rejestr produkcji zgadza się z plikiem z repo co do sumy SHA-256 —
    # zastosowanych migracji nigdy nie edytujemy ani nie aplikujemy drugi raz.
    # Dawna migracja 0004_doc_store istniała wyłącznie w linii main i została
    # usunięta przy uzgodnieniu B1 (nigdy nie trafiła na produkcję).
    path = os.path.join(ROOT, "db/d1/0005_document_template_drafts.sql")
    sql = open(path).read()
    checksum = hashlib.sha256(sql.encode()).hexdigest()
    rows = cf_deploy.d1_rows(DB, "SELECT version, checksum FROM saldo_d1_migrations ORDER BY version")
    applied = {int(r["version"]): r["checksum"] for r in rows}
    log("migration", f"production D1 migrations: {sorted(applied)}")
    if 5 in applied:
        if applied[5] != checksum:
            raise RuntimeError("migration 0005 checksum MISMATCH vs production registry — STOP")
        log("migration", f"0005 already applied, checksum ok ({checksum[:12]}…)")
        return
    lines = [ln for ln in sql.splitlines() if not ln.strip().startswith("--")]
    stmts = [s.strip() for s in "\n".join(lines).split(";") if s.strip()]
    for st in stmts:
        status, data = cf_deploy.d1(DB, st)
        if status != 200 or not data.get("success"):
            raise RuntimeError(f"D1 stmt failed HTTP {status}: {json.dumps(data.get('errors'))[:300]} :: {st[:70]}")
    cf_deploy.d1_rows(DB, "INSERT INTO saldo_d1_migrations (version, name, checksum) VALUES (5, 'document_template_drafts', ?)", [checksum])
    log("migration", f"0005 applied: {len(stmts)} statements, checksum {checksum[:12]}…")


def upload_assets():
    assets_dir = os.path.join(ROOT, ".open-next", "assets")
    files = {}
    by_hash = {}
    for dirpath, _dirs, names in os.walk(assets_dir):
        for name in sorted(names):
            full = os.path.join(dirpath, name)
            rel = "/" + os.path.relpath(full, assets_dir).replace(os.sep, "/")
            raw = open(full, "rb").read()
            ext = os.path.splitext(name)[1].lstrip(".")
            h = blake3(base64.b64encode(raw) + ext.encode()).hexdigest()[:32]
            files[rel] = (h, raw, MIME.get("." + ext, "application/octet-stream"))
            by_hash[h] = (raw, MIME.get("." + ext, "application/octet-stream"))
    # Manifest API: kluczem jest ŚCIEŻKA od "/", wartością {hash, size}
    # (pierwsza próba z kluczem=hash zwróciła 10304 — poprawka sesji).
    manifest = {rel: {"hash": h, "size": len(raw)} for rel, (h, raw, _m) in files.items()}
    status, sess = cf_deploy.call("POST", f"/accounts/{ACCOUNT}/workers/scripts/{SCRIPT}/assets-upload-session",
                                  {"manifest": manifest})
    if status != 200 or not sess.get("success"):
        raise RuntimeError(f"assets session HTTP {status}: {json.dumps(sess.get('errors'))[:300]}")
    result = sess.get("result") or {}
    jwt = result.get("jwt")
    buckets = result.get("buckets") or []
    log("assets", f"{len(files)} files, buckets to upload: {[len(b) for b in buckets]}")
    completion = jwt
    for bucket in buckets:
        boundary = "----saldoassets" + uuid.uuid4().hex
        body = b""
        for entry in bucket:
            # bucket niesie hashe albo ścieżki — obsłuż oba kształty
            h = entry if entry in by_hash else files[entry][0]
            raw, mime = by_hash[h]
            body += f"--{boundary}\r\nContent-Disposition: form-data; name=\"{h}\"; filename=\"{h}\"\r\nContent-Type: {mime}\r\n\r\n".encode()
            body += base64.b64encode(raw) + b"\r\n"
        body += f"--{boundary}--\r\n".encode()
        status, up = raw_request("POST", "/accounts/" + ACCOUNT + "/workers/assets/upload?base64=true",
                                 body, headers={"Authorization": f"Bearer {jwt}"},
                                 content_type=f"multipart/form-data; boundary={boundary}")
        # Buckety pośrednie zwracają 202 (result pusty); JWT kompletacji
        # przychodzi w odpowiedzi 200 ostatniego bucketa.
        if status not in (200, 201, 202) or not (up.get("success") if isinstance(up, dict) else False):
            raise RuntimeError(f"assets upload HTTP {status}: {json.dumps((up or {}).get('errors'))[:300]}")
        completion = (up.get("result") or {}).get("jwt") or completion
        log("assets", f"bucket {len(bucket)} files ok (HTTP {status})")
    return completion


def put_worker(jwt):
    # .open-next/worker.js to tylko shim importujący moduły z .open-next —
    # PUT wymaga JEDNEGO zbundlowanego pliku (wrangler --dry-run --minify,
    # krok bundle w main); stary rozmiar produkcyjny ~27 MB to właśnie on.
    worker_path = "/tmp/saldo-dist/worker.js"
    raw = open(worker_path, "rb").read()
    sha = hashlib.sha256(raw).hexdigest()
    log("deploy", f"worker.js {len(raw)} B sha256 {sha[:12]}…")
    status, sdata = cf_deploy.call("GET", f"/accounts/{ACCOUNT}/workers/scripts/{SCRIPT}/settings")
    if status != 200:
        raise RuntimeError(f"settings GET HTTP {status}")
    st = sdata.get("result") or {}
    bindings = [b for b in (st.get("bindings") or []) if b.get("type") != "secret_text"]
    # DOC_STORE_SHADOW świadomie NIEobecna w bindingach = flaga wyłączona.
    bindings = [b for b in bindings if b.get("name") not in ("DOC_STORE_SHADOW", "DOC_STORE_SHADOW_ORGS")]
    metadata = {"main_module": "worker.js", "bindings": bindings,
                "compatibility_date": st.get("compatibility_date") or "2026-12-01",
                "assets": {"jwt": jwt, "config": {}}}
    if st.get("compatibility_flags"):
        metadata["compatibility_flags"] = st["compatibility_flags"]
    if st.get("usage_model"):
        metadata["usage_model"] = st["usage_model"]
    if st.get("limits"):
        metadata["limits"] = st["limits"]
    if st.get("observability"):
        metadata["observability"] = st["observability"]
    boundary = "----saldoship" + uuid.uuid4().hex
    body = b""
    body += f"--{boundary}\r\nContent-Disposition: form-data; name=\"metadata\"\r\nContent-Type: application/json\r\n\r\n".encode()
    body += json.dumps(metadata).encode() + b"\r\n"
    body += f"--{boundary}\r\nContent-Disposition: form-data; name=\"worker.js\"; filename=\"worker.js\"\r\nContent-Type: application/javascript+module\r\n\r\n".encode()
    body += raw + b"\r\n"
    body += f"--{boundary}--\r\n".encode()
    status, rdata = cf_deploy.call("PUT", f"/accounts/{ACCOUNT}/workers/scripts/{SCRIPT}",
                                   body, content_type=f"multipart/form-data; boundary={boundary}")
    if status != 200 or not rdata.get("success"):
        raise RuntimeError(f"PUT worker HTTP {status}: {json.dumps(rdata.get('errors'))[:400]}")
    return (rdata.get("result") or {})


def http(method, url, timeout=30):
    cmd = ["curl", "-s", "-m", str(timeout), "-w", "\n%{http_code}", "-X", method,
           "-H", "User-Agent: Mozilla/5.0 (X11; Linux x86_64) ship_saldo_cf.py/1.0", url]
    r = subprocess.run(cmd, capture_output=True, text=True)
    body, _, code = r.stdout.rpartition("\n")
    return int(code), body


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--skip-build", action="store_true")
    ap.add_argument("--skip-bundle", action="store_true")
    ap.add_argument("--skip-deploy", action="store_true")
    a = ap.parse_args()
    if not a.skip_build:
        r = subprocess.run(["npx", "opennextjs-cloudflare", "build"], cwd=ROOT,
                           capture_output=True, text=True)
        if r.returncode != 0:
            raise RuntimeError("opennext build failed: " + (r.stdout + r.stderr)[-1200:])
        log("build", "opennext build ok")
    if not a.skip_bundle:
        r = subprocess.run(["npx", "wrangler", "deploy", "--dry-run", "--minify",
                            "--outdir", "/tmp/saldo-dist"], cwd=ROOT,
                           capture_output=True, text=True)
        if r.returncode != 0:
            raise RuntimeError("wrangler bundle failed: " + (r.stdout + r.stderr)[-800:])
        log("build", "wrangler bundle ok")
    if a.skip_deploy:
        log("deploy", "skipped")
        return 0
    apply_d1_migration_0005()
    jwt = upload_assets()
    res = put_worker(jwt)
    log("deploy", f"PUT ok, keys: {sorted(res.keys())[:8]}")
    out = {}
    for i in range(8):
        code, body = http("GET", f"{LIVE}/api/health")
        out["health"] = (code, body[:200])
        if code == 200:
            break
        import time
        time.sleep(10)
    code, body = http("GET", f"{LIVE}/")
    out["home_http"] = code
    code, body = http("GET", f"{LIVE}/templates")
    out["templates_http"] = code
    out["templates_has_stworz"] = "Stwórz z opisu" in body or "Stworz z opisu" in body
    code, body = http("POST", f"{LIVE}/api/cron/backup")
    out["backup_post"] = (code, body[:200])
    rows = cf_deploy.d1_rows(DB, "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'doc_store%'")
    out["doc_store_tables"] = sorted(r["name"] for r in rows)
    rows = cf_deploy.d1_rows(DB, "SELECT name FROM sqlite_master WHERE type='table' AND name = 'document_template_drafts'")
    out["document_template_drafts_table"] = bool(rows)
    rows = cf_deploy.d1_rows(DB, "SELECT version FROM saldo_d1_migrations ORDER BY version")
    out["d1_migrations"] = [int(r["version"]) for r in rows]
    try:
        rows = cf_deploy.d1_rows(DB, "SELECT id, status, created_at FROM backup_runs ORDER BY created_at DESC LIMIT 3")
        out["backup_runs_latest"] = rows
    except Exception as e:  # noqa: BLE001
        out["backup_runs_latest"] = f"unavailable: {e}"
    print(json.dumps(out, indent=1, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
