// Outgoing email through Resend's HTTP API. Optional: without RESEND_API_KEY and
// EMAIL_FROM nothing is sent, and callers fall back to showing the link to copy.

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

// Never throws. An invitation is still valid when its email fails, so the caller needs an
// answer to show the admin, not an error.
const sendEmail = async ({ to, subject, text, html }) => {
  const { RESEND_API_KEY, EMAIL_FROM } = process.env;
  if (!RESEND_API_KEY || !EMAIL_FROM) return { sent: false, reason: 'not_configured' };
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: EMAIL_FROM, to: [to], subject, text, html }),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      console.error('Email was not accepted by Resend:', response.status, await response.text());
      return { sent: false, reason: 'failed' };
    }
    return { sent: true };
  } catch (error) {
    console.error('Could not send email:', error.message);
    return { sent: false, reason: 'failed' };
  }
};

const sendMediatorInvitation = ({ to, firstName, url, days }) => {
  const greeting = firstName ? `Hello ${firstName},` : 'Hello,';
  const intro = 'You have been invited to join Lucid Ledger as a mediator, helping to resolve disputes between workers and employers.';
  const steps = 'To accept, open the link, log in, and make sure your login has both a verified email address and a verified phone number. An administrator will then confirm your account.';
  const expiry = `The link works once and expires in ${days} days. If you were not expecting this, you can ignore it.`;
  return sendEmail({
    to,
    subject: 'Your invitation to mediate on Lucid Ledger',
    text: [greeting, intro, steps, url, expiry].join('\n\n'),
    html: `<p>${escapeHtml(greeting)}</p><p>${intro}</p><p>${steps}</p>`
      + `<p><a href="${escapeHtml(url)}">Accept the invitation</a></p><p>${expiry}</p>`
  });
};

module.exports = { sendEmail, sendMediatorInvitation };
