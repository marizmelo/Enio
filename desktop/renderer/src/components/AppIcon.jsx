import {
  BookOpen,
  Box,
  Briefcase,
  Calendar,
  CheckSquare,
  ClipboardList,
  FileText,
  Folder,
  Heart,
  Home,
  ListChecks,
  MapPin,
  MessagesSquare,
  Package,
  ShoppingCart,
  Star,
  User,
  Users,
  Wallet,
} from "lucide-react";

/**
 * The icon an app names in its manifest, from a closed list. An app is a
 * folder of data, so it cannot bring a picture of its own; a name this
 * list does not hold draws the plain box, never nothing.
 */
const ICONS = {
  "book-open": BookOpen,
  box: Box,
  briefcase: Briefcase,
  calendar: Calendar,
  "check-square": CheckSquare,
  "clipboard-list": ClipboardList,
  "file-text": FileText,
  folder: Folder,
  heart: Heart,
  home: Home,
  "list-checks": ListChecks,
  "map-pin": MapPin,
  "messages-square": MessagesSquare,
  package: Package,
  "shopping-cart": ShoppingCart,
  star: Star,
  user: User,
  users: Users,
  wallet: Wallet,
};

export function AppIcon({ name, className }) {
  const Icon = ICONS[name] ?? Box;
  return <Icon className={className} aria-hidden="true" />;
}
