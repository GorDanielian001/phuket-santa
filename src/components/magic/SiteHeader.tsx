import { BRAND } from "@/lib/contacts";
import { ContactLinks } from "./ContactLinks";
import { Countdown } from "./Countdown";

/** Logo, countdown and contacts. Phones: logo and contacts on one row, countdown below. */
export function SiteHeader() {
  return (
    <header className="relative z-20 mx-auto grid max-w-6xl grid-cols-[auto_1fr] items-center gap-y-4 px-4 sm:px-6 lg:grid-cols-[1fr_auto_1fr]">
      <a href="/" className="justify-self-start">
        <img src="/logo.png" alt={BRAND} width={560} height={493} className="h-16 w-auto sm:h-20" />
      </a>
      <ContactLinks withLabel className="justify-self-end lg:order-3" />
      <div className="col-span-2 lg:order-2 lg:col-span-1">
        <Countdown />
      </div>
    </header>
  );
}
