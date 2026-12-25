import type { NextRequest } from "next/server";
import { allowsOptInQuery, isFalsePreference, isTruePreference, parsePreferredLanguages } from "@/server/common/validation/source-preferences.schema";
import { CONTENT_PREFERENCE_COOKIE, DATA_SAVER_COOKIE, LANGUAGE_PREFERENCE_COOKIE, NON_EXPLICIT_PREFERENCE_COOKIE } from "@/shared/sources/content-policy";
import type { SourceReadOptions } from "@/shared/sources/source-types";

/** Public request options are always safe. Do not treat a browser cookie as age proof. */
export function getRequestReadOptions(request: NextRequest): SourceReadOptions {
  const params = request.nextUrl.searchParams;
  const languages = parsePreferredLanguages(params.get("languages") ?? request.cookies?.get(LANGUAGE_PREFERENCE_COOKIE)?.value);
  return {
    hideNsfw: true,
    preferredLanguages: languages?.length ? languages.slice(0, 5) : undefined,
    dataSaver: isTruePreference(params.get("dataSaver") ?? request.cookies?.get(DATA_SAVER_COOKIE)?.value),
  };
}

/** The 18+ preference is an explicit, non-authenticated browser declaration. */
export async function getVerifiedRequestReadOptions(request: NextRequest): Promise<SourceReadOptions> {
  const safe = {
    ...getRequestReadOptions(request),
    ...(isTruePreference(request.cookies?.get(NON_EXPLICIT_PREFERENCE_COOKIE)?.value) &&
      allowsOptInQuery(request.nextUrl.searchParams.get("showNonExplicit"), "true") ? { showNonExplicit: true } : {}),
  };
  const requested = isFalsePreference(request.cookies?.get(CONTENT_PREFERENCE_COOKIE)?.value);
  const query = request.nextUrl.searchParams.get("hideNsfw");
  if (!requested || !allowsOptInQuery(query, "false")) return safe;
  return { ...safe, hideNsfw: false, allowRestrictedSources: true };
}
