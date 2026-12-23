const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATE_PREFIX = /^\d{4}-\d{2}-\d{2}(?=$|[T ])/;
const DATED_TEXT = /^(?:(?:[a-z]{3},?\s+)?\d{1,2}\s+[a-z]{3}\s+\d{4}|[a-z]{3,9}\s+\d{1,2},\s+\d{4})\b/i;

// Preserve date-only precision. Numeric feeds may use epoch seconds or milliseconds.
export function normalizeSourceDate(value) {
  const text = typeof value === "string" ? value.trim() : "";
  const numeric = typeof value === "number" || /^\d{10}$|^\d{13}$/.test(text);
  if (numeric) {
    const epoch = Number(value);
    if (!Number.isFinite(epoch) || epoch <= 0) return null;
    return new Date(epoch < 1e12 ? epoch * 1000 : epoch).toJSON();
  }
  if (!text || (!ISO_DATE_PREFIX.test(text) && !DATED_TEXT.test(text))) return null;
  if (ISO_DATE_PREFIX.test(text)) {
    const day = text.slice(0, 10);
    if (new Date(`${day}T00:00:00Z`).toJSON()?.slice(0, 10) !== day) return null;
    if (DATE_ONLY.test(text)) return day;
    if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i.test(text)) return null;
    // Without a timezone the time of day is ambiguous across deployments.
    if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) return new Date(`${text.replace(" ", "T")}Z`).toJSON() ? day : null;
  }
  if (DATED_TEXT.test(text) && !/\d{1,2}:\d{2}/.test(text)) {
    return new Date(`${text} 00:00:00 GMT`).toJSON()?.slice(0, 10) ?? null;
  }
  return new Date(text).toJSON();
}

export function getPostingTime(job, now = Date.now()) {
  const value = normalizeSourceDate(job.postedAt);
  if (!value) return null;
  const timestamp = Date.parse(value);
  // The old `date` field sometimes contained a scrape or update timestamp.
  if (!Number.isFinite(timestamp) || timestamp > now) return null;
  return { value, timestamp, dateOnly: DATE_ONLY.test(value) };
}

export function applyListingMetadata(job, line) {
  const field = line.replace(/\*\*/g, "").match(/^(location|(?:date\s+)?posted(?: on)?|published(?: on)?)\s*:\s*(.+)$/i);
  if (!field) return false;
  if (field[1].toLowerCase() === "location") job.location = field[2].trim();
  else job.postedAt = normalizeSourceDate(field[2]) ?? job.postedAt;
  return true;
}

const ZERO_PAY = /^(?:(?:₹|\$|€|£|inr|rs\.?|usd)\s*)?0+(?:\.0+)?(?:\s*(?:\/\s*(?:mo(?:nth)?|yr|year|hour|hr)|per\s+(?:month|year|hour)))?$/i;
const UNPAID_VALUE = /^(?:un[- ]?paid|non[- ]?paid|no (?:stipend|salary|pay)|zero (?:stipend|salary|pay))$/i;
const NON_GUARANTEED_PAY = /\b(?:commission|incentives?|reimbursements?|performance[- ]based)\b/i;
const AMOUNT = /\d+(?:[,.]\d+)*/g;
const AMOUNT_FORMAT = /(?:₹|\$|€|£|\b(?:inr|usd|rs\.?)\s*)\s*\d|^\d[\d,.]*(?:\s*(?:[km]\b|lpa\b|lakh\b|\/|per\b|[-–—]\s*\d)|\s*$)|^\d[\d,.]*\s+[A-Z]{3}(?:\s*\/|$)/i;

export function formatPayRange(minimum, maximum, currency, period) {
  const min = Number(minimum);
  const max = Number(maximum);
  const hasMin = Number.isFinite(min) && min > 0;
  const hasMax = Number.isFinite(max) && max > 0;
  if (!hasMin && !hasMax) return undefined;
  const amount = hasMin && hasMax ? min === max ? String(min) : `${min}–${max}` : hasMin ? `From ${min}` : `Up to ${max}`;
  return `${amount}${currency ? ` ${currency}` : ""}${period ? ` / ${period}` : ""}`;
}

export function getCompensation(job) {
  const status = String(job.paid_unpaid ?? "").trim();
  const description = job.description || "";
  const labels = [...description.matchAll(/^\s*(?:salary|base pay|stipend|compensation)\s*:\s*([^\n]+)$/gim)].map(match => match[1]);
  const fields = [job.stipend, job.salary, ...labels].map(value => String(value ?? "").trim());
  const title = job.title || "";
  const negatedUnpaid = /\bnot\s+(?:an?\s+)?unpaid\b/gi;
  const explicitText = `${title}\n${description}`.replace(negatedUnpaid, "");
  const unpaid = job.isPaid === false || job.paid === false || /^volunteer$/i.test(job.employmentType || "") || UNPAID_VALUE.test(status) ||
    fields.some(value => UNPAID_VALUE.test(value) || ZERO_PAY.test(value)) ||
    /\b(?:un[- ]?paid|non[- ]paid)\b/i.test(title.replace(negatedUnpaid, "")) ||
    /\b(?:un[- ]?paid|non[- ]paid)\s+(?:internship|role|position|job)\b|\b(?:this|the)\s+(?:internship|role|position|job)\s+is\s+unpaid\b|\b(?:zero|no)\s+(?:stipend|salary|pay)\b(?!\s+(?:data|information|info|amount|range|details|disclosed|listed|specified|increase|raise)\b)/i.test(explicitText);
  if (unpaid) return { status: "unpaid", label: "Unpaid" };

  const amount = fields.find(value => AMOUNT_FORMAT.test(value.replace(/^(?:from|up to)\s+/i, "")) && !NON_GUARANTEED_PAY.test(value) &&
    (value.match(AMOUNT) || []).some(number => Number(number.replace(/,/g, "")) > 0));
  if (amount) return { status: "paid", label: amount };
  if (job.isPaid === true || job.paid === true || /^paid$/i.test(status) || fields.some(value => /^paid$/i.test(value)) ||
    /\bpaid\s+internship\b/i.test(title) || /\b(?:this|the)\s+(?:internship|role|position)\s+is\s+(?:a\s+)?paid\b/i.test(description)) {
    return { status: "paid", label: "Paid · amount unknown" };
  }
  return { status: "unknown", label: "Unknown" };
}
