import type { ReactNode } from "react";
import { HomeView } from "@/components/home/home-view";

export default function HomeLayout({ children }: { children: ReactNode }) {
  return <HomeView>{children}</HomeView>;
}
