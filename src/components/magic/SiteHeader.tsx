import { BRAND } from "@/lib/contacts";
import { ContactLinks } from "./ContactLinks";
import { Countdown } from "./Countdown";

/** Logo, countdown and contacts. Phones: logo and contacts on one row, countdown below. */
export function SiteHeader() {
  return (
    <header className="relative z-20 mx-auto grid max-w-6xl grid-cols-[auto_1fr] items-center gap-y-4 px-4 sm:px-6 lg:grid-cols-[1fr_auto_1fr]">
      <a href="/" aria-label={BRAND} className="flex items-center gap-2.5 justify-self-start">
        <img src="/favicon.svg" alt="" width={44} height={44} className="h-11 w-11 shrink-0" />
        <span className="flex flex-col leading-none">
          <span className="font-display text-2xl font-bold italic text-gold">Сказка</span>
          <span className="mt-0.5 text-[11px] font-medium tracking-wide text-gold-soft/90">
            на Пхукете
          </span>
        </span>
      </a>
      <ContactLinks withLabel className="justify-self-end lg:order-3" />
      <div className="col-span-2 lg:order-2 lg:col-span-1">
        <Countdown />
      </div>
    </header>
  );
}
