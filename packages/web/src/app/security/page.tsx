import Link from "next/link";
import { BitatlasLogo } from "@/design-system/logo/BitatlasLogo";
import { Button } from "@/design-system/components/Button";

export const metadata = {
  title: "Security Whitepaper — BitAtlas",
  description:
    "How BitAtlas delivers zero-knowledge encryption for autonomous AI agents. A deep dive into our cryptographic architecture, threat model, and agent UX design.",
};

function Section({ id, children, className = "" }: { id?: string; children: React.ReactNode; className?: string }) {
  return (
    <section id={id} className={"max-w-4xl mx-auto px-6 py-16 " + className}>
      {children}
    </section>
  );
}

function H2({ children }: { children: React.ReactNode }) {
  return <h2 className="font-semibold text-[28px] text-ink-900 tracking-tight mb-6">{children}</h2>;
}
function H3({ children }: { children: React.ReactNode }) {
  return <h3 className="font-semibold text-[18px] text-ink-900 mb-3">{children}</h3>;
}
function P({ children }: { children: React.ReactNode }) {
  return <p className="text-ink-500 leading-relaxed mb-4">{children}</p>;
}
function Code({ children }: { children: React.ReactNode }) {
  return (
    <pre className="bg-ink-100 text-[13px] p-6 rounded-xl overflow-x-auto mb-6 font-mono leading-relaxed border border-ink-200 text-ink-700">
      {children}
    </pre>
  );
}

const FAQ = [
  {
    q: "Can BitAtlas read my files?",
    a: "No. Files are encrypted in your browser with AES-256-GCM before upload, and the web app doesn't send us your password or master key. We can see file and folder names, file types and sizes. Two exceptions: accounts from before 28 December 2026 send their password at their first login after that date, and in rare cases for longer (see section 3). And our hosted MCP server receives your master key if you use it, so run the MCP server yourself to avoid that.",
  },
  {
    q: "What encryption does BitAtlas use?",
    a: "AES-256-GCM for file contents, with a random key for every file. Your browser turns your password into two separate keys: a login key, which it sends to us, and a wrapping key, which it doesn't. The login key can't be turned back into the one that protects your files.",
  },
  {
    q: "What happens to my data if I forget my password?",
    a: "Your master key is stored encrypted with a key only your password can produce, so there is no password reset that recovers data. Saving the master key from Settings is not a full backup: to reach your files with it, you also need a working API key. This is the deliberate cost of zero-knowledge: only you can decrypt your files.",
  },
  {
    q: "Where is my data stored?",
    a: "On European infrastructure in Finland (Hetzner), outside US CLOUD Act jurisdiction. Data residency and sovereignty are architectural, not a policy promise.",
  },
];

export default function SecurityWhitepaper() {
  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map((f) => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: f.a },
    })),
  };

  return (
    <div className="bg-ink-25 text-ink-900 min-h-screen">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqSchema) }}
      />

      {/* ── Nav ── */}
      <header className="fixed top-0 w-full z-50 bg-white/90 backdrop-blur-xl border-b border-ink-100">
        <div className="flex justify-between items-center w-full px-6 py-4 max-w-7xl mx-auto">
          <Link href="/" aria-label="BitAtlas home">
            <BitatlasLogo size={28} color="#2563EB" wordColor="#081220" />
          </Link>
          <Link href="/" className="text-[13px] font-medium text-ink-500 hover:text-ink-900 transition-colors">
            ← Back to Home
          </Link>
        </div>
      </header>

      {/* ── Hero ── */}
      <header className="pt-32 pb-16 px-6 bg-ink-900 text-white text-center relative overflow-hidden">
        <div className="relative z-10 max-w-3xl mx-auto">
          <span className="inline-block px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest bg-white/10 text-white mb-6">
            Security Whitepaper
          </span>
          <h1 className="text-[40px] md:text-[52px] font-semibold leading-tight tracking-[-0.025em] mb-6">
            Zero-Knowledge Encryption for Autonomous AI Agents
          </h1>
          <p className="text-ink-300 text-[17px] max-w-2xl mx-auto leading-relaxed">
            How BitAtlas protects agentic data with client-side cryptography, European-only infrastructure, and a threat model designed for a world where AI agents outnumber humans.
          </p>
          <p className="text-ink-500 text-sm mt-8">
            Version 1.0 · March 2026 · BitAtlas Security Team
          </p>
        </div>
      </header>

      {/* ── Table of Contents ── */}
      <Section className="border-b border-ink-100">
        <H2>Contents</H2>
        <ol className="space-y-2 text-ink-500">
          {[
            ["problem",       "The Problem: Agents Need Memory, Memory Needs Walls"],
            ["architecture",  "Cryptographic Architecture"],
            ["key-derivation","Key Derivation & Management"],
            ["file-lifecycle","File Encryption Lifecycle"],
            ["agent-ux",      "Agent UX: Security Without Friction"],
            ["threat-model",  "Threat Model"],
            ["infra",         "Infrastructure & Compliance"],
            ["comparison",    "How We Compare"],
            ["conclusion",    "Conclusion"],
          ].map(([id, title], i) => (
            <li key={id}>
              <a href={"#" + id} className="hover:text-brand-500 transition-colors">
                <span className="font-semibold text-brand-500 mr-2">{i + 1}.</span>
                {title}
              </a>
            </li>
          ))}
        </ol>
      </Section>

      {/* ── 1. Problem ── */}
      <Section id="problem" className="border-b border-ink-100">
        <H2>1. The Problem: Agents Need Memory, Memory Needs Walls</H2>
        <P>Autonomous AI agents are the fastest-growing class of cloud consumers. They generate, store, and retrieve sensitive data at a pace that dwarfs human users. Yet the storage layer they depend on — S3 buckets, managed databases, cloud drives — was designed with a fundamental assumption: the service provider is trusted.</P>
        <P>In the agentic era, that assumption breaks down. An agent orchestrating financial workflows stores API keys, transaction logs, and user data. A medical research agent holds patient records. A legal agent manages contracts. If the storage provider can read this data, every breach, subpoena, or insider threat becomes an existential risk.</P>
        <P>BitAtlas exists to solve this. We provide persistent, globally available storage where <strong>the server is cryptographically blind</strong>. Someone who copies our database and drives gets encrypted files, and would have to guess your password to open them. They would see metadata such as file names and sizes, which we don&apos;t encrypt.</P>
      </Section>

      {/* ── 2. Architecture ── */}
      <Section id="architecture" className="border-b border-ink-100">
        <H2>2. Cryptographic Architecture</H2>
        <H3>Design Principles</H3>
        <ul className="list-disc pl-6 space-y-2 text-ink-500 mb-6">
          <li><strong className="text-ink-900">Zero-knowledge:</strong> The web app sends us neither your password, nor your master key, nor the contents of your files. Sections 3 and 6 list the exceptions.</li>
          <li><strong className="text-ink-900">Client-side cryptography:</strong> All encryption and decryption occurs locally — in the browser (Web Crypto API) or in the agent runtime (Node.js crypto).</li>
          <li><strong className="text-ink-900">Defense in depth:</strong> TLS 1.3 in transit, AES-256-GCM at rest, and separate keys for logging in and for encryption. The server stores only a bcrypt hash of the login key.</li>
          <li><strong className="text-ink-900">Minimal trust:</strong> The database and storage hold encrypted files, encrypted keys and metadata such as file names.</li>
          <li><strong className="text-ink-900">Agent-native:</strong> Designed from day one for MCP (Model Context Protocol) integration while maintaining full security boundaries.</li>
        </ul>
        <H3>Cryptographic Primitives</H3>
        <div className="overflow-x-auto mb-6">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="border-b border-ink-200">
                <th className="text-left py-3 pr-4 font-semibold text-brand-500">Purpose</th>
                <th className="text-left py-3 pr-4 font-semibold text-brand-500">Algorithm</th>
                <th className="text-left py-3 font-semibold text-brand-500">Parameters</th>
              </tr>
            </thead>
            <tbody className="text-ink-500">
              {[
                ["File encryption",   "AES-256-GCM",    "256-bit key, 96-bit IV, 128-bit auth tag"],
                ["Password stretching","PBKDF2-SHA256", "600,000 iterations, random salt per account"],
                ["Key separation",    "HKDF-SHA256",    "One login key and one wrapping key"],
                ["Login key hashing", "bcrypt",         "Cost 12, on the server"],
                ["Master key wrapping","AES-256-GCM",   "Wrapping key encrypts the master key"],
                ["File key wrapping", "AES-256-GCM",    "Master key encrypts per-file keys"],
                ["Transport",         "TLS 1.3",        "ECDHE key exchange, AES-GCM cipher suites"],
              ].map(([p, a, params]) => (
                <tr key={p} className="border-b border-ink-100">
                  <td className="py-3 pr-4">{p}</td>
                  <td className="py-3 pr-4 font-mono text-[12px]">{a}</td>
                  <td className="py-3">{params}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      {/* ── 3. Key Derivation ── */}
      <Section id="key-derivation" className="border-b border-ink-100">
        <H2>3. Key Derivation &amp; Management</H2>
        <P>When you log in, your password stays in your browser. The browser stretches it, then makes two separate keys from the result: one to log in with, and one that protects your master key.</P>
        <H3>Logging In</H3>
        <Code>{"Password + salt → PBKDF2-SHA256 (600,000 iterations) → Stretched key\nStretched key → HKDF-SHA256 → Login key\n  → Sent to the server, which stores only its bcrypt hash\n  → Cannot be turned back into the stretched key"}</Code>
        <H3>Protecting Your Files (client-side only)</H3>
        <Code>{"Stretched key → HKDF-SHA256 → Wrapping key\n  → Never leaves the browser\nWrapping key → decrypts → 256-bit Master Key\n  → The server stores it only in encrypted form"}</Code>
        <P>If our database is stolen, the attacker still has to guess your password, and each guess costs them 600,000 rounds. A long, unique password makes that impractical. Accounts created before 28 December 2026 move to this design at their next login. That login sends the password one last time, because the server has no other way to check it. Until then, and for a limited time afterwards, a guess against those accounts costs 100,000 rounds. Very long passwords (72 bytes or more) move only once your browser has opened all the files in the account with them. Until then, each login sends the password.</P>
        <H3>Per-File Key Architecture</H3>
        <P>Each file gets its own randomly generated 256-bit AES-GCM key. This per-file key is then encrypted (&ldquo;wrapped&rdquo;) with the owner&apos;s master key. The wrapped key is stored server-side alongside the encrypted blob. This design means:</P>
        <ul className="list-disc pl-6 space-y-2 text-ink-500 mb-4">
          <li>Compromising one file key does not compromise any other file.</li>
          <li>No file key can be read without the master key.</li>
          <li>A single file can be shared by handing over its key, without exposing the owner&apos;s master key.</li>
        </ul>
      </Section>

      {/* ── 4. File Lifecycle ── */}
      <Section id="file-lifecycle" className="border-b border-ink-100">
        <H2>4. File Encryption Lifecycle</H2>
        <H3>Upload (Encryption)</H3>
        <Code>{"1. User or Agent selects a file\n2. Client generates a random 256-bit file key\n3. File is encrypted with AES-256-GCM using the file key\n   → Produces: encrypted blob + IV + authentication tag\n4. File key is wrapped with the owner's master key (AES-256-GCM)\n   → Produces: ownerEncryptedKey + ownerIV\n5. Upload to server:\n   • Encrypted blob → S3-compatible object storage (EU-only)\n   • ownerEncryptedKey, IV, authTag → PostgreSQL (EU-only)\n6. Server never sees: plaintext file, file key, or master key"}</Code>
        <H3>Download (Decryption)</H3>
        <Code>{"1. Client requests file metadata from API\n2. Server returns:\n   • Presigned URL to the encrypted blob\n   • ownerEncryptedKey, IV, authTag\n3. Client decrypts:\n   a. Unwrap ownerEncryptedKey using master key → file key\n   b. Download encrypted blob via presigned URL\n   c. Decrypt blob using file key + IV + authTag → plaintext\n4. Server never sees the plaintext at any point"}</Code>
        <P>The presigned URL mechanism ensures that even the download path is time-limited and authenticated, without requiring the server to proxy (and potentially inspect) the data.</P>
      </Section>

      {/* ── 5. Agent UX ── */}
      <Section id="agent-ux" className="border-b border-ink-100">
        <H2>5. Agent UX: Security Without Friction</H2>
        <P>The biggest challenge in zero-knowledge systems is usability. For human users, this means password prompts and key management. For AI agents, the challenge is different: how do you give an autonomous process access to encrypted data without creating a permanent security hole?</P>
        <H3>MCP Integration (Model Context Protocol)</H3>
        <P>BitAtlas is natively compatible with MCP, the emerging standard for AI agent tool use. An MCP-compatible agent (Claude, Cursor, Windsurf, or any custom agent) can:</P>
        <ul className="list-disc pl-6 space-y-2 text-ink-500 mb-6">
          <li><strong className="text-ink-900">List vault contents</strong> — see file names and metadata, but not file contents.</li>
          <li><strong className="text-ink-900">Upload encrypted files</strong> — encrypt locally in the agent&apos;s runtime before upload.</li>
          <li><strong className="text-ink-900">Download and decrypt</strong> — retrieve encrypted blobs and decrypt in-memory.</li>
          <li><strong className="text-ink-900">Search</strong> — query metadata without exposing contents.</li>
        </ul>
        <H3>API Key Scoping</H3>
        <P>Each API key has its own permissions and an optional expiry date:</P>
        <Code>{'{\n  "permissions": ["read", "write"],\n  "expiresAt": "2027-04-25T00:00:00Z"\n}'}</Code>
        <P>This means you can give an agent read-only access, or access that ends on a set date. Permissions apply to the whole vault, not to single files or categories.</P>
        <H3>The Agent Trust Boundary</H3>
        <P>The master key must be provided to the agent&apos;s runtime for decryption. This is the fundamental trust boundary: you trust the agent&apos;s execution environment (its sandbox, its memory) the same way you trust your own browser. BitAtlas does not attempt to solve the &ldquo;malicious agent&rdquo; problem — that&apos;s the agent framework&apos;s responsibility. When you run the MCP server yourself, the master key stays on your machine and <strong>we never receive it</strong>.</P>
        <div className="bg-brand-50 border border-brand-100 rounded-xl p-6 mt-6">
          <p className="font-semibold text-brand-600 mb-2">Key Insight</p>
          <p className="text-ink-500 text-[14px]">
            In the agentic world, the storage provider should be the <em>least trusted</em> component. BitAtlas is designed so that our database, backups and staff never hold the keys that open your files.
          </p>
        </div>
      </Section>

      {/* ── 6. Threat Model ── */}
      <Section id="threat-model" className="border-b border-ink-100">
        <H2>6. Threat Model</H2>
        <div className="space-y-5">
          {[
            { threat: "Server breach (database exfiltration)", impact: "Metadata only", reason: "The attacker gets encrypted files, encrypted keys and metadata such as file names. To open a file they have to guess the owner's password, and each guess is deliberately slow." },
            { threat: "Attacker controls our web server",      impact: "Partly mitigated", reason: "The web app doesn't normally send us passwords or master keys, so an attacker who only reads traffic on our server doesn't get them. The one-time login of an older account is the exception. An attacker who changed the web app or its login service could also trick browsers into revealing a password. Every web app has this limit. Running the MCP server yourself avoids it." },
            { threat: "Insider threat (rogue employee)",       impact: "Metadata only", reason: "Our database holds no passwords and no readable master keys, and our storage holds only encrypted files. The hosted MCP server is the exception: it uses the master key you send it." },
            { threat: "Government subpoena / court order",     impact: "Encrypted data only", reason: "We can hand over encrypted files and metadata such as file names. We don't have the password or master key needed to decrypt the files." },
            { threat: "Man-in-the-middle attack",              impact: "Mitigated",reason: "TLS for all connections, and file contents are encrypted with AES-256-GCM before they are sent. Someone who broke TLS could still tamper with the web app or its login service." },
            { threat: "Compromised agent runtime",             impact: "Scoped",   reason: "If an agent's environment is compromised, the attacker gains access to the master key in memory and can decrypt files the agent has access to. This is bounded by API key scoping and session expiry." },
            { threat: "Weak password",                         impact: "User responsibility", reason: "PBKDF2 with 600,000 iterations slows down guessing, but can't save a weak password. We ask for at least 12 characters. Use a long one that you don't use anywhere else." },
          ].map((item) => (
            <div key={item.threat} className="bg-white rounded-xl p-6 border border-ink-100 shadow-sm">
              <div className="flex items-start justify-between gap-4 mb-3">
                <h4 className="font-semibold text-ink-900">{item.threat}</h4>
                <span className={
                  "flex-shrink-0 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider " +
                  (item.impact === "None" ? "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-100" :
                   item.impact === "Mitigated" ? "bg-brand-50 text-brand-600 ring-1 ring-inset ring-brand-100" :
                   "bg-amber-50 text-amber-700 ring-1 ring-inset ring-amber-200")
                }>
                  {item.impact}
                </span>
              </div>
              <p className="text-ink-500 text-[14px]">{item.reason}</p>
            </div>
          ))}
        </div>
      </Section>

      {/* ── 7. Infrastructure ── */}
      <Section id="infra" className="border-b border-ink-100">
        <H2>7. Infrastructure &amp; Compliance</H2>
        <H3>European Data Sovereignty</H3>
        <P>All BitAtlas infrastructure is hosted on European-owned providers. We do not use any US-owned cloud services (AWS, GCP, Azure) for data storage or processing. This means:</P>
        <ul className="list-disc pl-6 space-y-2 text-ink-500 mb-6">
          <li><strong className="text-ink-900">No CLOUD Act exposure:</strong> US law enforcement cannot compel a European provider to hand over data stored on European soil.</li>
          <li><strong className="text-ink-900">GDPR-native:</strong> Data residency is in Finland, fully within EU jurisdiction.</li>
          <li><strong className="text-ink-900">SOC 2 Type II:</strong> Our infrastructure providers maintain SOC 2 certification.</li>
        </ul>
        <H3>The Privacy Stack</H3>
        <div className="space-y-3 mb-6">
          {[
            ["Encryption",   "AES-256-GCM — client-side, before upload"],
            ["Key Derivation","PBKDF2-SHA256 — 600,000 iterations, random salt per account"],
            ["Authentication","Separate login key — the password is never sent"],
            ["Storage",      "Hetzner Cloud — Finland"],
            ["Transport",    "TLS 1.3 — ECDHE + AES-GCM"],
            ["Data at Rest", "Double encrypted — AES-GCM blob + provider-level encryption"],
          ].map(([label, value]) => (
            <div key={label} className="flex gap-4 text-[14px]">
              <span className="font-semibold text-brand-500 w-36 flex-shrink-0">{label}</span>
              <span className="text-ink-500">{value}</span>
            </div>
          ))}
        </div>
      </Section>

      {/* ── 8. Comparison ── */}
      <Section id="comparison" className="border-b border-ink-100">
        <H2>8. How We Compare</H2>
        <div className="overflow-x-auto mb-6">
          <table className="w-full text-[14px] border-collapse">
            <thead>
              <tr className="border-b border-ink-200">
                <th className="text-left py-3 pr-4 font-semibold text-brand-500">Feature</th>
                <th className="text-left py-3 pr-4 font-semibold text-brand-500">BitAtlas</th>
                <th className="text-left py-3 pr-4 font-semibold text-brand-500">AWS S3</th>
                <th className="text-left py-3 font-semibold text-brand-500">Google Drive</th>
              </tr>
            </thead>
            <tbody className="text-ink-500">
              {[
                ["Zero-knowledge encryption",  "✅ Client-side",  "❌ Server-side keys",    "❌ Google holds keys"],
                ["Agent-native API (MCP)",      "✅ Built-in",     "❌ Not supported",       "❌ Not supported"],
                ["EU-only infrastructure",      "✅ Hetzner DE/FI","⚠️ EU region option",   "⚠️ EU region option"],
                ["No CLOUD Act exposure",       "✅",              "❌ US company",          "❌ US company"],
                ["Per-file key isolation",      "✅",              "❌ Bucket-level",        "❌ Account-level"],
                ["Scoped API keys",             "✅ Per-agent",    "⚠️ IAM policies",       "⚠️ OAuth scopes"],
                ["No password recovery by us","✅",             "N/A",                    "❌ Google can recover"],
              ].map(([feature, ba, s3, gd]) => (
                <tr key={feature} className="border-b border-ink-100">
                  <td className="py-3 pr-4 font-medium text-ink-700">{feature}</td>
                  <td className="py-3 pr-4">{ba}</td>
                  <td className="py-3 pr-4">{s3}</td>
                  <td className="py-3">{gd}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      {/* ── 9. Conclusion ── */}
      <Section id="conclusion">
        <H2>9. Conclusion</H2>
        <P>The agentic era demands a new category of storage infrastructure — one where the provider is cryptographically excluded from accessing the data it stores. BitAtlas delivers this through client-side AES-256-GCM encryption, separate keys for logging in and for encryption, per-file key isolation, and European-only infrastructure.</P>
        <P>For AI agents, we provide MCP-native integration with scoped API keys and clear trust boundaries. For humans, we provide the peace of mind that comes from knowing that we can&apos;t read the contents of your files.</P>
        <P>Zero-knowledge is not a feature toggle. It is the architecture.</P>

        <div className="mt-12 bg-ink-900 rounded-2xl px-10 py-12 text-center">
          <h3 className="text-[24px] font-semibold text-white mb-4">
            Ready to give your agents a vault?
          </h3>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <Link href="/register">
              <Button variant="primary" size="lg">Get Started Free</Button>
            </Link>
            <Link href="/">
              <Button variant="ghost" size="lg" className="text-white border-ink-600 hover:bg-ink-800">
                Back to Home
              </Button>
            </Link>
          </div>
        </div>
      </Section>

      {/* ── FAQ ── */}
      <Section id="faq">
        <H2>Frequently asked</H2>
        <div className="flex flex-col divide-y divide-ink-200 border-t border-ink-200">
          {FAQ.map((f) => (
            <div key={f.q} className="py-6">
              <H3>{f.q}</H3>
              <P>{f.a}</P>
            </div>
          ))}
        </div>
      </Section>

      {/* ── Footer ── */}
      <footer className="bg-ink-900 border-t border-ink-800 py-8 text-center">
        <p className="font-mono text-[12px] text-ink-500">
          © 2026 BitAtlas · Secure Intelligence Layer · Version 1.0 ·{" "}
          <Link href="/privacy" className="hover:text-white transition-colors">Privacy</Link>
        </p>
      </footer>

    </div>
  );
}
