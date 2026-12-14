// Field checks for the site helper. They mirror functions/api/intake.js so most mistakes are caught
// before the post; the server still re-checks everything. Each returns { ok, value } or { ok:false, error }.
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/;
const HOST_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const BAD_SUFFIX = /\.(local|localhost|internal|lan|home|corp|intranet|test|invalid|example|onion|arpa)$/;
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;

const clean = (v) => String(v == null ? "" : v).replace(CONTROL, "").trim();
const fail = (error) => ({ ok: false, error });

export function text(max, emptyMsg) {
  return (raw) => {
    const v = clean(raw);
    if (!v) return fail(emptyMsg);
    if (v.length > max) return fail(`That's a bit long. Please keep it under ${max} characters.`);
    return { ok: true, value: v };
  };
}

export function optionalText(max) {
  return (raw) => {
    const v = clean(raw);
    if (v.length > max) return fail(`That's a bit long. Please keep it under ${max} characters.`);
    return { ok: true, value: v };
  };
}

export function email(raw) {
  const v = clean(raw);
  if (!v) return fail("Please add an email address.");
  if (v.length > 254 || !EMAIL_RE.test(v)) return fail("That email doesn't look right. It should look like name@example.com.");
  return { ok: true, value: v };
}

export function phone(raw) {
  const v = clean(raw);
  const digits = v.replace(/\D/g, "");
  if (!v) return fail("Please add a phone number.");
  if (v.length > 40 || digits.length < 7 || digits.length > 15) return fail("That phone number doesn't look right. Please include the area code.");
  return { ok: true, value: v };
}

export function website(raw) {
  let v = clean(raw);
  const bad = "Please add your website, like yourbusiness.com or https://yourbusiness.com.";
  if (!v || v.length > 300 || /\s/.test(v)) return fail(bad);
  if (/^[a-z][a-z0-9+.\-]*:/i.test(v) && !/^https?:\/\//i.test(v)) return fail(bad);
  if (!/^https?:\/\//i.test(v)) v = "https://" + v.replace(/^\/\//, "");
  let u;
  try { u = new URL(v); } catch { return fail(bad); }
  if (u.username || u.password) return fail(bad);
  if (u.port && !((u.protocol === "https:" && u.port === "443") || (u.protocol === "http:" && u.port === "80"))) return fail(bad);
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!HOST_RE.test(host) || BAD_SUFFIX.test(host)) return fail(bad);
  return { ok: true, value: v.length <= 300 ? v : v.slice(0, 300) };
}
