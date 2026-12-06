import Link from "next/link";
import { UI, t } from "../lib/text.ts";

export default function NotFound() {
  return (
    <main className="fallback">
      <h1>404</h1>
      <p>{t(UI.notFound)}</p>
      <p lang="en">{UI.notFound.en}</p>
      <Link href="/">{t(UI.home)}</Link>
    </main>
  );
}
