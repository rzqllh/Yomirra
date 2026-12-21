import { byokRequired } from "./ai-provider";

export interface OCRRequest {
  imageBase64?: string;
  mimeType?: string;
  imageUrl?: string;
}

export interface OCRResponse {
  success: boolean;
  text?: string;
  detectedLanguage?: string;
  lines?: string[];
  error?: string;
  code?: "BYOK_REQUIRED" | "MISSING_IMAGE";
}


export async function performPageOCR(params: OCRRequest): Promise<OCRResponse> {
  if (!params.imageBase64 && !params.imageUrl) {
    return { success: false, code: "MISSING_IMAGE", error: "Gambar wajib diisi." };
  }
  return byokRequired;
}
