import { defineHandler } from 'void';
import { ValidationError } from 'void/handler';

export const loader = defineHandler((c) => ({ view: c.req.query('view') ?? 'edit' }));
export const actions = {
  save: defineHandler(async (c) => {
    const { name } = await c.req.json<{ name: string }>();
    if (!name.trim()) throw new ValidationError({ name: 'Name is required.' });
  }),
};
