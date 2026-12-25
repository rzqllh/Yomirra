import { z } from "zod";

export const deploymentNotifySchema = z.object({ commit: z.string().optional() });
export const telegramUpdateSchema = z.object({
  message: z.object({
    text: z.string().optional(),
    chat: z.object({ id: z.union([z.number().int(), z.string().min(1)]) }).optional(),
  }).optional(),
}).refine(value => !value.message?.text || !!value.message.chat);
