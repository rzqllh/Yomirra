"use client";

import * as React from "react";
import { SearchPageView } from "@/features/search";
import SearchLoading from "./loading";

export default function SearchPage() {
  return (
    <React.Suspense fallback={<SearchLoading />}>
      <SearchPageView />
    </React.Suspense>
  );
}
