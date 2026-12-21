import { byokRequired } from "./ai-provider";

export interface VisionAnalysisRequest {
  imageBase64?: string;
  mimeType?: string;
  imageUrl?: string;
}

export interface PanelBox {
  id: number;
  description?: string;
}

export interface VisionAnalysisResponse {
  success: boolean;
  readingDirection?: "rtl" | "ltr" | "vertical";
  detectedBubblesCount?: number;
  summary?: string;
  panels?: PanelBox[];
  error?: string;
  code?: "BYOK_REQUIRED" | "MISSING_IMAGE";
}


export async function analyzeMangaPageVision(params: VisionAnalysisRequest): Promise<VisionAnalysisResponse> {
  if (!params.imageBase64 && !params.imageUrl) {
    return { success: false, code: "MISSING_IMAGE", error: "Gambar wajib diisi." };
  }
  return byokRequired;
}
