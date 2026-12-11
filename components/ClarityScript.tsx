import Script from 'next/script';
import { IS_LOCAL_MODE } from '@/dev/local-mode';  // DEV-LOCAL-MODE

/**
 * Microsoft Clarity: session recordings and heatmaps, for everyone who uses
 * the app (privacy notice, Sections 4 and 12).
 *
 * - Loads only when NEXT_PUBLIC_CLARITY_PROJECT_ID is set (the project id
 *   from the Clarity dashboard), and never in local dev mode.
 * - Only what people write, and who they are, is masked. Every element that
 *   shows note text, titles, domain or project names, cards and excerpts
 *   (which quote notes), chat, search boxes, names, emails or avatars carries
 *   data-clarity-mask="True"; the app's own interface text is recorded.
 *   Anything new that shows user content needs the same attribute: the
 *   privacy notice (Sections 3, 4 and 12) promises it is never recorded.
 *   The Clarity project must be set to Balanced masking (Strict hides all text).
 */

const PROJECT_ID = (process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID ?? '').trim();
// Clarity ids are short and alphanumeric; anything else is not put into the page.
const VALID_ID = /^[a-z0-9]{6,20}$/i.test(PROJECT_ID);

export default function ClarityScript() {
  if (IS_LOCAL_MODE || !VALID_ID) return null;  // DEV-LOCAL-MODE
  return (
    <Script id="microsoft-clarity" strategy="afterInteractive">
      {`(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,"clarity","script","${PROJECT_ID}");`}
    </Script>
  );
}
