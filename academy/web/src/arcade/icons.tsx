import { Droplets, Factory, GlassWater, MessagesSquare, Puzzle, Rocket, Search, Tag, Trophy, Truck, Waves, Wrench, Zap, type LucideIcon } from "lucide-react";

// Each Arcade game's icon (the twelve games: the owner's package 03 and 16).
const ICONS: Record<string, LucideIcon> = {
  "pipe-master": Droplets,
  "ro-matchmaker": Puzzle,
  "water-ninja": Zap,
  "catch-the-flow": GlassWater,
  "water-factory": Factory,
  "stock-detective": Search,
  "delivery-dash": Truck,
  "fix-the-flow": Wrench,
  "brand-it-right": Tag,
  "quiz-arena": Trophy,
  "customer-challenge": MessagesSquare,
  "mission-control": Rocket,
};
export function GameIcon({ id, size = 26 }: { id: string; size?: number }) {
  const I = ICONS[id] ?? Waves;
  return <I size={size} />;
}
