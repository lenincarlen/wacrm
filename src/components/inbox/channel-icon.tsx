import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import type { Channel } from "@/lib/channels/types";

// Simplified, single-colour channel glyphs drawn in the lucide style
// (24×24, 2px stroke) — lucide ships no brand icons. Each takes the
// channel's brand colour so a conversation's origin reads at a glance.

const BRAND_COLOR: Record<Channel, string> = {
  whatsapp: "text-[#25D366]",
  messenger: "text-[#0084FF]",
  instagram: "text-[#E1306C]",
};

function Glyph({ channel }: { channel: Channel }) {
  switch (channel) {
    case "whatsapp":
      return (
        <>
          <path d="M3 21l1.65-3.8a9 9 0 1 1 3.4 2.9L3 21" />
          <path d="M9 10a.5.5 0 0 0 1 0V9a.5.5 0 0 0-1 0v1a5 5 0 0 0 5 5h1a.5.5 0 0 0 0-1h-1a.5.5 0 0 0 0 1" />
        </>
      );
    case "messenger":
      return (
        <>
          <path d="M12 3C7 3 3 6.7 3 11.3c0 2.6 1.3 4.9 3.3 6.4V21l3-1.7c.9.3 1.8.4 2.7.4 5 0 9-3.7 9-8.4S17 3 12 3z" />
          <path d="m7.5 13.5 3-3.2 2.2 2.1 3.8-3.9" />
        </>
      );
    case "instagram":
      return (
        <>
          <rect x="3" y="3" width="18" height="18" rx="5" />
          <circle cx="12" cy="12" r="4" />
          <circle cx="17.5" cy="6.5" r="0.5" fill="currentColor" />
        </>
      );
  }
}

interface ChannelIconProps {
  channel: Channel;
  className?: string;
  /** Adds an accessible label and tooltip with the channel name. */
  labelled?: boolean;
}

export function ChannelIcon({ channel, className, labelled = true }: ChannelIconProps) {
  const t = useTranslations("Channels");
  const label = t(channel);
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("size-4 shrink-0", BRAND_COLOR[channel], className)}
      role={labelled ? "img" : undefined}
      aria-label={labelled ? label : undefined}
      aria-hidden={labelled ? undefined : true}
    >
      {labelled && <title>{label}</title>}
      <Glyph channel={channel} />
    </svg>
  );
}
