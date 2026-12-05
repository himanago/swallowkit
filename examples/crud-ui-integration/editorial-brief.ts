import { z } from 'zod/v4';
export const EditorialBrief = z.object({
  id: z.string(), title: z.string().min(1), summary: z.string().optional(),
  createdAt: z.string().optional(), updatedAt: z.string().optional(),
});
export type EditorialBrief = z.infer<typeof EditorialBrief>;
// Configure authentication with plan/apply auth before scaffolding this model.
export const authPolicy = { roles: ['editor'] };
