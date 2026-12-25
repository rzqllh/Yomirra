import type { ReactNode } from "react";
import { HomeView } from "@/features/home";

export default function HomeLayout({ children }: { children: ReactNode }) {
  return <HomeView>{children}</HomeView>;
}
