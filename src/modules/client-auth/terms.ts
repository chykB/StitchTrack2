// Client-facing demonstration Terms content. This is deliberately explicit
// that these are not final, legally approved production Terms.
export const CLIENT_TERMS_VERSION = "client-demo-2026-12-14";

export type ClientTermsSection = {
  readonly heading: string;
  readonly paragraphs: readonly string[];
};

export const CLIENT_TERMS_DOCUMENT = {
  version: CLIENT_TERMS_VERSION,
  title: "StitchTrack Client Demonstration Terms",
  notice:
    "These are demonstration terms for a portfolio application. They are not final " +
    "legally approved production Terms and create no commercial or professional obligations.",
  sections: [
    {
      heading: "Synthetic data only",
      paragraphs: [
        "Use StitchTrack only for a portfolio demonstration with synthetic data. " +
          "Do not enter real customer, personal, business, payment, or confidential information.",
      ],
    },
    {
      heading: "Independently authorized customer relationships",
      paragraphs: [
        "Each verified invitation separately authorizes access only to the specific " +
          "customer and tailoring business named in that invitation. Access to one business " +
          "never grants access to another business or customer. Matching names, email addresses, " +
          "phone numbers, or other customer details never authorize access, and one client " +
          "identity may hold multiple relationships only when each relationship is independently " +
          "verified and accepted.",
      ],
    },
    {
      heading: "Email-code authentication",
      paragraphs: [
        "Clients use passwordless email-code authentication. A single-use six-digit code is " +
          "sent to the invited email address and must be kept private. Control of that email " +
          "address is required; possession of a customer record or phone number is not authentication.",
      ],
    },
    {
      heading: "Access revocation",
      paragraphs: [
        "A tailoring business or StitchTrack may revoke access to a customer relationship or " +
          "restrict sessions for security, misuse, or operational reasons. Client sessions expire " +
          "after seven fixed days without automatic renewal, and expired or revoked sessions " +
          "require fresh authentication. Revoking access to one relationship does not grant or " +
          "remove access to a different independently authorized relationship.",
      ],
    },
    {
      heading: "Responsible use",
      paragraphs: [
        "Keep verification codes private, do not attempt to access another person's account or " +
          "business, do not bypass verification or rate limits, and report suspected security issues. " +
          "Do not use the demonstration for real payments, commercial commitments, or unlawful activity.",
      ],
    },
    {
      heading: "Limited functionality",
      paragraphs: [
        "StitchTrack is a demonstration under active development. Features may change, be " +
          "unavailable, or lose synthetic data, and no service level, business continuity, data " +
          "retention, backup, or support commitment is promised. These demonstration terms are " +
          "not final legally approved production Terms.",
      ],
    },
  ],
} as const satisfies {
  version: string;
  title: string;
  notice: string;
  sections: readonly ClientTermsSection[];
};
