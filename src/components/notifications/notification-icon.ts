import {
  AlarmClock,
  AtSign,
  Bell,
  Bot,
  CalendarCheck,
  CalendarDays,
  Clock,
  Hourglass,
  ListTodo,
  Radar,
  ShieldCheck,
  Undo2,
  UserPlus,
  Users,
  Wallet,
  Zap,
  type LucideIcon,
} from "lucide-react";

import type { Notification } from "@/types";

/** Icon per notification type, for the Notificações screen and the bell. */
export const NOTIFICATION_ICON: Record<Notification["type"], LucideIcon> = {
  conversation_assigned: UserPlus,
  agency_access_request: ShieldCheck,
  task_due: ListTodo,
  agenda_booking: CalendarDays,
  agenda_google: CalendarCheck,
  assistente: Bot,
  team_queue: Users,
  conversation_overdue: AlarmClock,
  conversation_returned: Undo2,
  radar: Radar,
  automacao: Zap,
  custos: Wallet,
  snooze_ended: Clock,
  mention: AtSign,
  cliente_esperando: Hourglass,
};

export function notificationIcon(type: Notification["type"]): LucideIcon {
  return NOTIFICATION_ICON[type] ?? Bell;
}
