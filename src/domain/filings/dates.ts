/**
 * Date arithmetic for filing deadlines expressed in months
 * (SD-Z2: 6 months, SD-3: 1 month). Day is clamped to the target
 * month's length (31 Jan + 1 month = last day of February), matching
 * the civil-law end-of-term rule of art. 112 KC applied via
 * art. 12 § 3 Ordynacji podatkowej.
 */
export function addMonthsDate(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const total = (m - 1) + months;
  const year = y + Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12 + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)}`;
}
