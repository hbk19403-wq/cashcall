import Link from "next/link";

export const metadata = { title: "Data Security & Privacy — CashCall", description: "How CashCall keeps your restaurant's financial data private, isolated, and encrypted." };

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="mb-10">
    <h2 className="text-lg font-bold text-white mb-4">{title}</h2>
    {children}
  </div>
);

const Fact = ({ icon, title, body }: { icon: string; title: string; body: string }) => (
  <div className="flex gap-4 p-4 rounded-xl mb-3" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.07)" }}>
    <div className="text-2xl shrink-0">{icon}</div>
    <div>
      <div className="text-sm font-semibold text-white mb-1">{title}</div>
      <div className="text-sm text-gray-400 leading-relaxed">{body}</div>
    </div>
  </div>
);

export default function SecurityPage() {
  return (
    <div className="min-h-screen px-4 py-14" style={{ background: "#060b18" }}>
      <div style={{ maxWidth: 680, margin: "0 auto" }}>

        {/* Header */}
        <Link href="/" className="text-sm text-teal-500 hover:text-teal-400 transition-colors mb-8 inline-block">← cashcall.io</Link>
        <div className="mb-12">
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium mb-4"
            style={{ background: "rgba(0,212,168,0.1)", border: "1px solid rgba(0,212,168,0.2)", color: "#00d4a8" }}>
            🔐 Security & Privacy
          </div>
          <h1 className="text-3xl font-bold text-white mb-3">Your data is yours. Period.</h1>
          <p className="text-gray-400 leading-relaxed">
            CashCall was built for restaurant operators who can't afford a data breach — financially or reputationally.
            Here's exactly how we protect your information, in plain language.
          </p>
        </div>

        {/* Account isolation */}
        <Section title="Account isolation">
          <p className="text-gray-400 text-sm leading-relaxed mb-4">
            Each account's data is separated from every other account in the database using Postgres Row Level
            Security. The rule is enforced by the database itself on every read and write, in addition to checks in
            our application code.
          </p>
          <Fact icon="🛡" title="Row Level Security on customer tables"
            body="Sales, invoices, payroll, vendor and integration records can only be read or changed by the account that owns the location they belong to. We test this with automated cross-account checks." />
          <Fact icon="🔒" title="Signed sessions"
            body="When you log in you receive a signed session token tied to your user ID. The database uses it to decide which rows you may see. Logging out ends the session." />
          <Fact icon="👁" title="Staff access"
            body="A small number of CashCall staff have administrative access for operations, billing and support, protected by separate credentials. Our servers process your data in readable form to run invoice scanning, price alerts and daily digests. We do not sell your data or use it for advertising." />
        </Section>

        {/* Encryption in transit */}
        <Section title="Encryption in transit and at rest">
          <Fact icon="🌐" title="TLS 1.3 everywhere"
            body="All data between your browser and our servers travels over TLS 1.3 — the same protocol used by your bank. There is no unencrypted path." />
          <Fact icon="💾" title="AES-256 at rest"
            body="Supabase stores all database data encrypted at rest on AWS infrastructure using AES-256. Even a physical disk theft yields nothing readable." />
          <Fact icon="☁" title="AWS infrastructure"
            body="CashCall runs on Vercel (frontend) and Supabase (database) — both hosted on AWS data centers with SOC 2 Type II certification and physical access controls." />
        </Section>

        {/* Account creation */}
        <Section title="Account creation">
          <p className="text-gray-400 text-sm leading-relaxed mb-4">
            Accounts are created through a personal invite link, or by signing up from a partner marketplace such as
            the Clover App Market.
          </p>
          <Fact icon="🎫" title="Single-use invite links"
            body="An invite link contains a random key, expires, and can only be used once. After your account is created the link stops working." />
          <Fact icon="🚫" title="No shared data"
            body="Each account sees only its own data. Customer data is never shared between accounts." />
        </Section>

        {/* Your rights */}
        <Section title="Your data rights">
          <div className="space-y-3">
            {[
              { right: "Export", desc: "You can request a full export of all your data at any time. We will deliver it as a JSON file within 24 hours." },
              { right: "Delete", desc: "You can request permanent deletion of your account and all associated data. Deletion is irreversible and completed within 72 hours." },
              { right: "Portability", desc: "Your data belongs to you. We will never sell it, share it with third parties for advertising, or use it to train AI models without your explicit consent." },
              { right: "Transparency", desc: "We will notify you within 72 hours of any confirmed security incident that affects your account." },
            ].map(({ right, desc }) => (
              <div key={right} className="flex gap-3 text-sm">
                <span className="text-teal-400 font-semibold shrink-0 w-20">{right}</span>
                <span className="text-gray-400">{desc}</span>
              </div>
            ))}
          </div>
        </Section>

        {/* Contact */}
        <div className="rounded-2xl p-6 border mt-8" style={{ background: "rgba(0,212,168,0.04)", borderColor: "rgba(0,212,168,0.2)" }}>
          <div className="text-sm font-semibold text-white mb-1">Questions about security?</div>
          <p className="text-sm text-gray-400 mb-3">We're happy to walk you through our architecture on a call before you sign up.</p>
          <a href="mailto:security@cashcall.io" className="text-teal-400 text-sm hover:text-teal-300 transition-colors">security@cashcall.io →</a>
        </div>

        <div className="mt-10 text-center text-xs text-gray-700">
          Last updated November 2026 · <Link href="/" className="hover:text-gray-500 transition-colors">cashcall.io</Link>
        </div>
      </div>
    </div>
  );
}
