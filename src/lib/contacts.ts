/** Public contacts shown on the site. */
export const BRAND = "Сказка на Пхукете";

const WHATSAPP_NUMBER = "66945868326";
const WHATSAPP_TEXT = "Здравствуйте! Хочу заказать Деда Мороза и Снегурочку на Пхукете.";

export const CONTACTS = [
  {
    id: "whatsapp",
    label: "WhatsApp",
    href: `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(WHATSAPP_TEXT)}`,
  },
  { id: "telegram", label: "Telegram", href: "https://t.me/skazka_phuket" },
  { id: "instagram", label: "Instagram", href: "https://www.instagram.com/skazka_na_phulete/" },
] as const;

export type ContactId = (typeof CONTACTS)[number]["id"];
