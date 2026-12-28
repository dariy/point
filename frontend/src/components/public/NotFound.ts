/**
 * The not-found block of the public site.
 *
 * A stale link must not be a dead end. The block gives a short message, a link
 * to the home page, a link to the tags, and a search form. PostPage, TagPage and
 * the router's generic fallback all use it.
 *
 * The block is built with DOM methods. The message is set with textContent, so
 * no escaping is necessary.
 */
import { ViewContext } from '../../utils/viewContext.ts';

export interface NotFoundOptions {
  /** A large heading above the message, for example "404". Optional. */
  heading?: string;
}

/** Build the not-found block. The message gets `role="alert"`. */
export function notFoundBlock(message: string, { heading }: NotFoundOptions = {}): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'error-page not-found';

  if (heading) {
    const h1 = document.createElement('h1');
    h1.className = 'error-title';
    h1.textContent = heading;
    wrap.appendChild(h1);
  }

  const p = document.createElement('p');
  p.className = 'error-message error-text';
  p.setAttribute('role', 'alert');
  p.textContent = message;
  wrap.appendChild(p);

  const links = document.createElement('nav');
  links.className = 'not-found-links';
  links.setAttribute('aria-label', 'Ways forward');
  const home = document.createElement('a');
  home.href = '/';
  home.textContent = 'Go to main';
  const tags = document.createElement('a');
  tags.href = '/tags';
  tags.textContent = 'Browse tags';
  links.append(home, tags);
  wrap.appendChild(links);

  const form = document.createElement('form');
  form.className = 'not-found-search';
  form.setAttribute('role', 'search');
  form.setAttribute('action', '/search');
  form.setAttribute('method', 'get');
  const input = document.createElement('input');
  input.type = 'search';
  input.name = 'q';
  input.placeholder = 'Search...';
  input.setAttribute('aria-label', 'Search posts');
  input.setAttribute('autocomplete', 'off');
  const button = document.createElement('button');
  button.type = 'submit';
  button.className = 'btn btn-secondary';
  button.textContent = 'Search';
  form.append(input, button);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q) return;
    // A missing tag or post must not scope the search: clear both.
    ViewContext.update({ query: q, tag: null, postSlug: null });
  });
  wrap.appendChild(form);

  return wrap;
}
