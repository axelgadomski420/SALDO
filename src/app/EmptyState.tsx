import Link from "next/link";

/**
 * Shared empty state: what is missing, why it matters and the next
 * concrete step — never a blank screen and never invented data.
 */
export default function EmptyState({
  title,
  description,
  actionHref,
  actionLabel,
  secondaryHref,
  secondaryLabel,
}: {
  title: string;
  description: string;
  actionHref?: string;
  actionLabel?: string;
  secondaryHref?: string;
  secondaryLabel?: string;
}) {
  return (
    <div className="empty-state" role="status">
      <strong>{title}</strong>
      <p>{description}</p>
      {(actionHref || secondaryHref) && (
        <p className="empty-state-actions">
          {actionHref && actionLabel ? (
            <Link href={actionHref} className="button empty-state-button">
              {actionLabel}
            </Link>
          ) : null}
          {secondaryHref && secondaryLabel ? (
            <Link href={secondaryHref}>{secondaryLabel}</Link>
          ) : null}
        </p>
      )}
    </div>
  );
}
