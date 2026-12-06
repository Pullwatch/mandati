import { PhoneApp } from "./PhoneApp.tsx";
import { PhoneFrame } from "./PhoneFrame.tsx";
import { demoMandateFromEnv } from "./mandateChoice.ts";
import { parseView } from "./nav.ts";

export default async function PhonePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { tab, feature, mandate } = await searchParams;
  return (
    <PhoneFrame>
      <PhoneApp
        initialView={parseView({ tab, feature })}
        mandateParam={typeof mandate === "string" ? mandate : undefined}
        // Read on the server at request time, so .env needs no rebuild (a restart of `pnpm dev` after editing .env).
        demoMandateId={demoMandateFromEnv(process.env.NEXT_PUBLIC_DEMO_MANDATE_ID)}
      />
    </PhoneFrame>
  );
}
