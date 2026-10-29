/**
 * What a form field holds when the form is submitted. Browser autofill, password managers and
 * accessibility or test tools can fill a field without the input events React listens for, so the
 * state can lag behind what the person sees: a submit handler reads the field itself, and falls back
 * to the state value only when the field isn't there.
 */
export function fieldValue(form: HTMLFormElement, name: string, fallback: string): string {
  const el = form.elements.namedItem(name);
  return el instanceof HTMLInputElement ? el.value : fallback;
}
