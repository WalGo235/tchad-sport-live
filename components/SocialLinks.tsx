const LINKS = [
  {
    label: "Facebook",
    href: "https://www.facebook.com/share/1EuKG8GEeD/",
    aria: "Page Facebook de TchadSportLive",
  },
  {
    label: "TikTok",
    href: "https://www.tiktok.com/@tchadsportlive",
    aria: "Compte TikTok de TchadSportLive",
  },
  {
    label: "Chaîne WhatsApp",
    href: "https://whatsapp.com/channel/0029Vb9JPa9DuMRjFo3Rld3t",
    aria: "Chaîne WhatsApp de TchadSportLive",
  },
  {
    label: "WhatsApp",
    href: "https://wa.me/23595696412",
    aria: "Écrire à TchadSportLive sur WhatsApp",
  },
];

export default function SocialLinks({
  variant = "footer",
}: {
  variant?: "footer" | "contact";
}) {
  const style =
    variant === "contact"
      ? "inline-block border border-gold text-gold font-semibold rounded-lg px-4 py-2 hover:bg-gold hover:text-night transition-colors"
      : "hover:text-sand transition-colors";

  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-3">
      {LINKS.map((l) => (
        <li key={l.label}>
          <a
            href={l.href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={l.aria}
            className={style}
          >
            {l.label}
          </a>
        </li>
      ))}
    </ul>
  );
}
