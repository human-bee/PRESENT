import { z } from 'zod';

export const taskPriorities = ['low', 'medium', 'high', 'urgent'] as const;
export const taskPrioritySchema = z.enum(taskPriorities);
export const dueDateSchema = z.iso.date();
export const taskDetailsSchema = z.object({
  dueDate: dueDateSchema.nullable().optional(),
  priority: taskPrioritySchema.optional(),
});
export type TaskPriority = z.infer<typeof taskPrioritySchema>;

export const taskStatuses = ['To do', 'Doing', 'Blocked', 'Done'] as const;
