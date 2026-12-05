"use client";
import { useState } from "react";
import { useSession } from "../../components/hooks.ts";
import { MandateDocument } from "../../components/MandateDocument.tsx";
import { MandateForm } from "../../components/MandateForm.tsx";
import { Loading } from "../../components/ui.tsx";

export default function MandatePage() {
  const session = useSession();
  const [fresh, setFresh] = useState(false);
  if (session === undefined) return <Loading />;
  if (session === null) return <MandateForm onSigned={() => setFresh(true)} />;
  return <MandateDocument key={session.signed.mandate.id} session={session} fresh={fresh} />;
}
