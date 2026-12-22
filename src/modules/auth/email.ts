import nodemailer from "nodemailer";
export type AuthEmail = { to: string; subject: string; text: string; html: string };
export type SendEmail = (message: AuthEmail) => Promise<void>;
function escape(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}
export function verificationEmail(to: string, otp: string): AuthEmail {
  if (!/^\d{6}$/.test(otp)) throw new Error("Invalid verification message.");
  return { to, subject: "Verify your StitchTrack email",
    text: "Your StitchTrack verification code is " + otp + ". It expires in five minutes. If you did not request this, ignore this email. Portfolio demonstration only.",
    html: "<h1>Verify your email</h1><p>Your StitchTrack code is <strong>" + otp + "</strong>.</p><p>It expires in five minutes. If you did not request this, ignore this email.</p><p>Portfolio demonstration only.</p>" };
}
export function recoveryEmail(to: string, url: string): AuthEmail {
  return { to, subject: "Reset your StitchTrack password",
    text: "Use this link to reset your StitchTrack password: " + url + "\nThis single-use link expires in 15 minutes. If you did not request this, ignore this email. Portfolio demonstration only.",
    html: '<h1>Reset your password</h1><p><a href="' + escape(url) + '">Choose a new password</a></p><p>This single-use link expires in 15 minutes. If you did not request this, ignore this email.</p><p>Portfolio demonstration only.</p>' };
}
// Generic client verification copy. It deliberately omits invitation details,
// business names and account existence signals from the message itself.
export function clientChallengeEmail(to: string, otp: string): AuthEmail {
  if (!/^\d{6}$/.test(otp)) throw new Error("Invalid verification message.");
  return {
    to,
    subject: "Your StitchTrack verification code",
    text:
      "Your StitchTrack verification code is " + otp +
      ". It expires in five minutes. If you did not request this, ignore this email. Portfolio demonstration only.",
    html:
      "<h1>Verify your email</h1><p>Your StitchTrack verification code is <strong>" + otp +
      "</strong>.</p><p>It expires in five minutes. If you did not request this, ignore this email.</p><p>Portfolio demonstration only.</p>",
  };
}
// Invitation email contains only the business name, the approved fragment-based
// link and the expiry. No orders, measurements, images, private notes or prices.
export function invitationEmail(
  to: string,
  input: { businessName: string; url: string; expiresAt: Date },
): AuthEmail {
  const business = input.businessName;
  const expiry = input.expiresAt.toISOString();
  return { to, subject: business + " invited you to StitchTrack",
    text: business + " invited you to their StitchTrack client portal.\n\nOpen this private invitation link: " + input.url +
      "\n\nSign in with " + to + ". The link is single-use and expires at " + expiry + " (UTC)." +
      "\nIf you were not expecting this invitation, ignore this email.\nPortfolio demonstration only.",
    html: "<h1>" + escape(business) + " invited you to StitchTrack</h1>" +
      '<p><a href="' + escape(input.url) + '">Open your private invitation</a></p>' +
      "<p>Sign in with " + escape(to) + ". The link is single-use and expires at <strong>" + escape(expiry) + "</strong> (UTC).</p>" +
      "<p>If you were not expecting this invitation, ignore this email.</p><p>Portfolio demonstration only.</p>" };
}
export function smtpOptions(env: Record<string, string | undefined> = process.env) {
  if (env.SMTP_HOST !== "smtp.gmail.com" || env.SMTP_PORT !== "465" || env.SMTP_SECURE !== "true" ||
      !env.SMTP_USER || !env.SMTP_APP_PASSWORD || !env.SMTP_FROM || /[\r\n]/.test(env.SMTP_FROM)) {
    throw new Error("Email delivery configuration is incomplete or invalid.");
  }
  return { host: env.SMTP_HOST, port: 465, secure: true,
    auth: { user: env.SMTP_USER, pass: env.SMTP_APP_PASSWORD },
    tls: { rejectUnauthorized: true, minVersion: "TLSv1.2" as const },
    logger: false, debug: false, connectionTimeout: 10_000, socketTimeout: 15_000 };
}
export function createEmailSender(env: Record<string, string | undefined> = process.env): SendEmail {
  // Lazy: builds, public pages, and tests neither connect nor send email.
  return async (message) => {
    try {
      const transport = nodemailer.createTransport(smtpOptions(env));
      await transport.sendMail({ ...message, from: env.SMTP_FROM });
    } catch { throw new Error("Email delivery is temporarily unavailable."); }
  };
}
