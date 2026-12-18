import {
  Activity, AlarmClock, AtSign, Award, BarChart3, Bell, BookOpen, Bot, Brain, Briefcase, Calendar, CalendarDays, Camera, ChartPie,
  CheckSquare, ClipboardList, Clock, Cloud, Code2, Compass, Cpu, Database, DollarSign, Edit3, FileSearch, FileText, Flag, FlaskConical,
  Folder, Gauge, Gift, Globe, GraduationCap, Hash, Heart, Home, Image, Inbox, Key, Layers, LayoutDashboard, Lightbulb, Link2, ListChecks,
  ListTodo, Mail, Map, Megaphone, MessageSquare, Mic, Newspaper, Notebook, Palette, PenTool, PieChart, Pin, Presentation, Rocket, Search,
  Send, Settings, Share2, ShoppingBag, Sparkles, Star, Target, Telescope, TrendingUp, Trophy, Users, Video, Wand2, Workflow, Zap,
  type LucideIcon,
} from 'lucide-react';

export const ICONS: Record<string, LucideIcon> = {
  Activity, AlarmClock, AtSign, Award, BarChart3, Bell, BookOpen, Bot, Brain, Briefcase, Calendar, CalendarDays, Camera, ChartPie,
  CheckSquare, ClipboardList, Clock, Cloud, Code2, Compass, Cpu, Database, DollarSign, Edit3, FileSearch, FileText, Flag, FlaskConical,
  Folder, Gauge, Gift, Globe, GraduationCap, Hash, Heart, Home, Image, Inbox, Key, Layers, LayoutDashboard, Lightbulb, Link2, ListChecks,
  ListTodo, Mail, Map, Megaphone, MessageSquare, Mic, Newspaper, Notebook, Palette, PenTool, PieChart, Pin, Presentation, Rocket, Search,
  Send, Settings, Share2, ShoppingBag, Sparkles, Star, Target, Telescope, TrendingUp, Trophy, Users, Video, Wand2, Workflow, Zap,
};

export const ICON_NAMES = Object.keys(ICONS);

export function Icon({ name, className, style }: { name?: string; className?: string; style?: React.CSSProperties }) {
  const C = (name && ICONS[name]) || Sparkles;
  return <C className={className} style={style} />;
}

export const COLOR_SWATCHES = ['#3b82f6', '#8b5cf6', '#06b6d4', '#10b981', '#f59e0b', '#f43f5e', '#ec4899', '#6366f1', '#14b8a6', '#84cc16', '#64748b', '#ef4444'];
