import { computed, signal } from 'hono/jsx/signal';
import type { InferProps } from 'void';
import { Form, Link, useForm, useNavigation } from 'void-plugin-hono-jsx';
import type { loader } from './signals.server';

export default function Signals({ view }: InferProps<typeof loader>) {
  const form = useForm('/signals?save', { name: '' });
  const navigation = useNavigation();
  const showPreview = signal(false);
  const preview = computed(() => (showPreview.value ? form.data.name : ''));
  const busy = computed(() => form.pending || navigation.state !== 'idle');
  const status = computed(() => {
    if (form.pending) return 'Saving';
    if (navigation.state === 'loading') return 'Loading';
    return form.errors.name ?? (form.wasSuccessful ? 'Saved' : 'Ready');
  });

  return (
    <main>
      <h1>{view}</h1>
      <Form form={form}>
        <input
          aria-label="Name"
          value={form.data.name}
          onInput={(event: Event) =>
            form.setData('name', (event.currentTarget as HTMLInputElement).value)
          }
        />
        <button type="button" onClick={() => (showPreview.value = !showPreview.value)}>
          Toggle preview
        </button>
        <output id="preview">{preview}</output>
        <button type="submit" disabled={busy}>
          Save
        </button>
        <output id="status">{status}</output>
      </Form>
      <Link href="/signals?view=review" preserveState prefetch={false}>
        Review
      </Link>
      <Link href="/signals" preserveState={false} prefetch={false}>
        Start over
      </Link>
    </main>
  );
}
