/**
 * reCAPTCHA's floating badge is hidden (global.css: .grecaptcha-badge), because on a phone it sits
 * over the bottom-right corner of the page. Google allows that only if the page says so in text,
 * with links to its Privacy Policy and Terms. Shown only when App Check, and so reCAPTCHA, is on.
 */
export default function RecaptchaNote() {
  if (!import.meta.env.VITE_RECAPTCHA_SITE_KEY) return null;
  return (
    <p className="recaptcha-note">
      This site is protected by reCAPTCHA and the Google{" "}
      <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">
        Privacy Policy
      </a>{" "}
      and{" "}
      <a href="https://policies.google.com/terms" target="_blank" rel="noreferrer">
        Terms of Service
      </a>{" "}
      apply.
    </p>
  );
}
