"use client";

import * as React from "react";
import { PageContainer } from "@/components/ui/layout";
import { Surface } from "@/components/ui/surface";
import { PullToRefresh } from "@/components/ui/pull-to-refresh";
import { DestinationHeader } from "@/components/chrome/header";

interface HomeViewProps {
  children?: React.ReactNode;
}

/**
 * Editorial canvas for Yomirra Beranda.
 * Clean, direct layout starting immediately with editorial spotlights and feeds.
 */
export function HomeView({ children }: HomeViewProps) {
  return (
    <PullToRefresh>
      <Surface variant="base" className="min-h-screen">
        <DestinationHeader
          destination="home"
          heroSearchAnchorId="home-hero-search"
          headingOwner="content"
        />
        <PageContainer hasMobileHeader>
          <div className="flex flex-col gap-8 md:gap-10">
            {children}
          </div>
        </PageContainer>
      </Surface>
    </PullToRefresh>
  );
}
