import Link from "next/link";
import { DemoBadge } from "../../components/HostedDemo.tsx";
import { HOSTED_TEXT } from "../../lib/hostedDemo.ts";

// Where pages that need the Gateway, agent, approver or Solana adapter lead in the hosted demo.
export default function LocalStackNotice() {
  return (
    <main className="fallback">
      <DemoBadge />
      <h1>{HOSTED_TEXT.noticeTitle.ka}</h1>
      <p lang="en">{HOSTED_TEXT.noticeTitle.en}</p>
      <p>{HOSTED_TEXT.noticeBody.ka}</p>
      <p lang="en">{HOSTED_TEXT.noticeBody.en}</p>
      <Link href="/control/phone">{HOSTED_TEXT.openPhone.ka} · {HOSTED_TEXT.openPhone.en}</Link>
    </main>
  );
}
