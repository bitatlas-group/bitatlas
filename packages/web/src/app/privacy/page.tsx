import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { BitatlasLogo } from "@/design-system/logo/BitatlasLogo";

export const metadata: Metadata = {
  title: "Privacy Policy — BitAtlas",
  description: "What BitAtlas stores about you, why, for how long, and how to delete it.",
  // Kept out of search on purpose. Don't add this page to the sitemap, or block it in
  // robots.txt: search engines have to be able to load it to see this.
  robots: { index: false, follow: true, noarchive: true },
};

const CONTACT = "support@legacyshield.eu";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-12">
      <h2 className="font-semibold text-[22px] text-ink-900 tracking-tight mb-4">{title}</h2>
      <div className="flex flex-col gap-4 text-ink-500 leading-relaxed">{children}</div>
    </section>
  );
}

function List({ children }: { children: ReactNode }) {
  return <ul className="list-disc pl-6 flex flex-col gap-2">{children}</ul>;
}

const B = ({ children }: { children: ReactNode }) => <strong className="font-semibold text-ink-900">{children}</strong>;

const A = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} className="text-brand-600 underline underline-offset-2 hover:text-brand-500">{children}</a>
);

const RETENTION: [string, string][] = [
  ["Account, files and folders", "Until you delete them or your account"],
  ["Contents of a file you delete", "Erased right away"],
  ["Records of deleted files, share links and API keys, such as names and dates", "Until you delete your account"],
  ["Sign-in sessions", "7 days after you last used them"],
  ["Files paid for with x402", "30 days, unless you renew them. Their name, size and dates stay on record after that"],
  ["Web server logs", "Up to 30 days"],
  ["Application logs", "Until the next release of BitAtlas, which starts a new log"],
  ["Emails you send us", "As long as we need them to help you"],
  ["Payment records", "7 years, where Dutch tax law requires it"],
];

export default function PrivacyPage() {
  return (
    <div className="bg-ink-25 text-ink-900 min-h-screen">
      <header className="bg-white border-b border-ink-100">
        <div className="flex justify-between items-center px-6 py-4 max-w-3xl mx-auto">
          <Link href="/" aria-label="BitAtlas home">
            <BitatlasLogo size={28} color="#2563EB" wordColor="#081220" />
          </Link>
          <Link href="/" className="text-[13px] font-medium text-ink-500 hover:text-ink-900 transition-colors">
            ← Back to Home
          </Link>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-6 py-14">
        <h1 className="text-[36px] font-semibold tracking-tight">Privacy Policy</h1>
        <p className="mt-2 text-[14px] text-ink-400">Last updated: 29 December 2026</p>

        <Section title="In short">
          <List>
            <li>Your files are encrypted on your device. We can&apos;t read them, unless you use our hosted MCP server.</li>
            <li>We can see their names, sizes, types and dates, and your email address.</li>
            <li>We use no cookies, analytics or ads, and we don&apos;t sell data.</li>
            <li>You can delete your account and everything in it under Settings.</li>
          </List>
        </Section>

        <Section title="Who we are">
          <p>
            BitAtlas is operated by Stephen Ballot, based in the Netherlands. For anything about your data,
            email <A href={`mailto:${CONTACT}`}>{CONTACT}</A>.
          </p>
        </Section>

        <Section title="What we store">
          <List>
            <li>
              <B>Your account:</B> your email address, when you signed up, and how much storage you use. Instead of
              your password, we store a hash of a login key that your browser makes from it. Accounts from before
              28 December 2026 may still have a hash of the password itself.
            </li>
            <li>
              <B>Your files:</B> the encrypted contents and encrypted keys. Not encrypted are file and folder names,
              file types, categories, tags, sizes and dates, so keep private details out of names.
            </li>
            <li>
              <B>Share links:</B> which file they open, when they expire and how often they were used. Anyone with the
              link can open the file and see its name.
            </li>
            <li>
              <B>API keys:</B> the name you give them, a hash, the first few characters and when they were last used.
            </li>
            <li>
              <B>Server logs:</B> your IP address, browser details, the address you requested, the time and, when you are
              signed in, your user ID.
            </li>
          </List>
          <p>
            You need an email address to have an account. Your browser also keeps a login token in its local storage, so
            that you stay signed in. It is removed when you sign out.
          </p>
        </Section>

        <Section title="Agents and the hosted MCP server">
          <p>
            If you run our MCP server yourself, your master key stays on your machine. If you use the one we host, it
            receives your keys with each request and can read the files your agent opens. It uses them to answer the
            request and doesn&apos;t store them. Send keys as headers, not in the web address, because web addresses can
            end up in server logs.
          </p>
        </Section>

        <Section title="Paying with x402">
          <p>
            Agents can pay per request without an account. The payment is checked and settled by a payment
            facilitator, currently Coinbase in the United States, which receives your wallet address and the amount. It
            is also recorded on the public Base blockchain. Anyone can read that, and nobody can erase it.
          </p>
        </Section>

        <Section title="Why we may use this data">
          <List>
            <li><B>To provide the service you asked for:</B> your account, files, share links, API keys and payments.</li>
            <li><B>Our legitimate interest in keeping the service secure and working:</B> server logs.</li>
            <li><B>Legal obligation:</B> payment records that tax law makes us keep.</li>
          </List>
          <p>We don&apos;t make automated decisions about you.</p>
        </Section>

        <Section title="Where it is, and who else handles it">
          <List>
            <li><B>Hetzner</B> hosts our server in Finland. Your account and files are stored there.</li>
            <li><B>Hover</B>, a Canadian company, handles emails you send us.</li>
            <li><B>Coinbase</B> handles x402 payments, as described above.</li>
          </List>
          <p>We share data with nobody else, unless the law requires it.</p>
        </Section>

        <Section title="How long we keep it">
          <div className="overflow-x-auto">
            <table className="w-full text-[14px] border-collapse">
              <tbody>
                {RETENTION.map(([what, howLong]) => (
                  <tr key={what} className="border-b border-ink-100 align-top">
                    <th scope="row" className="text-left font-semibold text-ink-900 py-3 pr-6 w-1/2">{what}</th>
                    <td className="py-3">{howLong}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>

        <Section title="Deleting your account">
          <p>
            Sign in, open Settings and choose <B>Delete my account</B>. Your account, file records, share links and
            API keys are deleted at once, and your encrypted files are erased right after. We keep your user ID for
            a day or two to check that nothing was left behind, and server logs disappear on the schedule above.
            Nobody can undo a deletion, so download what you want to keep first.
          </p>
          <p>If you can&apos;t sign in, email us.</p>
        </Section>

        <Section title="Your rights">
          <p>
            You can ask us for a copy of your data, or ask us to correct it, delete it, limit how we use it or hand it
            over in a common file format. You can also object to how we use it. Email{" "}
            <A href={`mailto:${CONTACT}`}>{CONTACT}</A> and we will answer within one month. We may ask you to show that
            the account is yours. We can&apos;t decrypt your files for you, but you can download them from your vault.
          </p>
          <p>
            If you are not happy with how we handle your data, you can complain to the Dutch data protection authority,{" "}
            <A href="https://autoriteitpersoonsgegevens.nl/en">Autoriteit Persoonsgegevens</A>, or to the authority in
            your own country.
          </p>
        </Section>

        <Section title="Changes">
          <p>When something changes, we update this page and the date at the top.</p>
        </Section>
      </main>
    </div>
  );
}
