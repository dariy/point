/**
 * settingsFields: the input kind of each setting key, the labels, the
 * default-on toggles, and the FormData collection of a rendered form.
 */
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { setupDOM, must } from './helpers/dom.ts';
import { renderFields, collectUpdates, labelFor, isToggleKey } from '../src/components/light/settingsFields.ts';

describe('settingsFields', () => {
  let dom: ReturnType<typeof setupDOM>;
  beforeEach(() => { dom = setupDOM(); });
  afterEach(() => { dom.cleanup(); });

  /** Render `keys` into a form and return it. */
  function form(keys: string[], settings: Record<string, unknown>, ctx = {}) {
    const { inputs, toggles } = renderFields(keys, settings, ctx);
    const el = document.createElement('form');
    el.innerHTML = `${inputs}${toggles}`;
    document.body.appendChild(el);
    return el;
  }

  test('labels: an override, else the key in title case', () => {
    assert.equal(labelFor('tags_visibility'), 'Tags visible to');
    assert.equal(labelFor('site_name'), 'Site Name');
  });

  test('toggle keys', () => {
    for (const k of ['enable_comments', 'show_exif', 'remark_auth_anon', 'remark_smtp_tls', 'remark_simple_view', 'remark_no_footer', 'strip_gps_public']) {
      assert.ok(isToggleKey(k), k);
    }
    assert.ok(!isToggleKey('site_name'));
  });

  test('a toggle is a checkbox pill; a default-on key with no value is checked', () => {
    const el = form(['enable_comments', 'remark_simple_view', 'show_login_link', 'show_exif', 'enable_x'], { enable_comments: '1', show_exif: 'false', enable_x: true });
    const box = (k: string) => must(el.querySelector<HTMLInputElement>(`input[name="${k}"]`));
    assert.equal(box('enable_comments').type, 'checkbox');
    assert.ok(box('enable_comments').checked);
    assert.ok(box('remark_simple_view').checked, 'never saved: on, as the backend reads it');
    assert.ok(box('show_login_link').checked, 'never saved: on, as the footer reads it');
    assert.ok(!box('show_exif').checked);
    assert.ok(box('enable_x').checked);
    assert.match(el.textContent ?? '', /Simple view \(minimal widget UI\)/);
  });

  test('the page pickers list the pages only, with a preview link for the chosen one', () => {
    const posts = [
      { type: 'page', slug: 'about', title: 'About me' },
      { type: 'page', slug: 'home', title: '' },
      { type: 'post', slug: 'a-post', title: 'A post' },
    ];
    const el = form(['about_post_id', 'home_page_post_id'], { about_post_id: 'about' }, { posts });
    const about = must(el.querySelector<HTMLSelectElement>('select[name="about_post_id"]'));
    assert.deepEqual([...about.querySelectorAll('option')].map(o => o.textContent), ['— None —', 'About me', 'home']);
    assert.equal(about.value, 'about');
    assert.equal(el.querySelectorAll('.settings-preview-link').length, 1);
    assert.equal(must(el.querySelector('.settings-preview-link')).getAttribute('href'), '/posts/about');
  });

  test('the selects choose the saved value or the default', () => {
    const el = form(
      ['default_theme', 'immersive_nav_direction', 'exif_visibility', 'tags_visibility'],
      { default_theme: 'dark', immersive_nav_direction: 'feed' },
    );
    const val = (k: string) => must(el.querySelector<HTMLSelectElement>(`select[name="${k}"]`)).value;
    assert.equal(val('default_theme'), 'dark');
    assert.equal(val('immersive_nav_direction'), 'feed');
    assert.equal(val('exif_visibility'), 'hide');
    assert.equal(val('tags_visibility'), 'hidden');
    const el2 = form(['immersive_nav_direction', 'exif_visibility', 'tags_visibility'], { exif_visibility: 'all', tags_visibility: 'all' });
    assert.equal(must(el2.querySelector<HTMLSelectElement>('select[name="immersive_nav_direction"]')).value, 'chronological');
    assert.equal(must(el2.querySelector<HTMLSelectElement>('select[name="exif_visibility"]')).value, 'all');
  });

  test('the text areas, the title format, the numbers and the plain text field', () => {
    const el = form(
      ['footer_copyright', 'default_post_title_format', 'gemini_prompt_tags', 'gemini_prompt_other', 'posts_per_page', 'remark_smtp_port', 'site_name'],
      { footer_copyright: '© me', default_post_title_format: '', gemini_prompt_tags: 'birds', posts_per_page: 12, site_name: 'Mine' },
    );
    assert.equal(must(el.querySelector<HTMLTextAreaElement>('textarea[name="footer_copyright"]')).value, '© me');
    assert.match(el.textContent ?? '', /Today: /, 'the title format shows today');
    const prompt = must(el.querySelector<HTMLTextAreaElement>('textarea[name="gemini_prompt_tags"]'));
    assert.equal(prompt.getAttribute('placeholder'), 'relevant keyword tags');
    assert.equal(must(el.querySelector('textarea[name="gemini_prompt_other"]')).getAttribute('placeholder'), '');
    assert.equal(must(el.querySelector<HTMLInputElement>('input[name="posts_per_page"]')).type, 'number');
    assert.equal(must(el.querySelector<HTMLInputElement>('input[name="remark_smtp_port"]')).type, 'number');
    assert.equal(must(el.querySelector<HTMLInputElement>('input[name="site_name"]')).value, 'Mine');
  });

  test('a secret is a password field; an OAuth secret shows its callback URL', () => {
    Object.assign(window, { location: { origin: 'https://example.test' } });
    const el = form(['gemini_api_key', 'remark_auth_github_csec', 'remark_smtp_password'], {});
    for (const k of ['gemini_api_key', 'remark_auth_github_csec', 'remark_smtp_password']) {
      assert.equal(must(el.querySelector<HTMLInputElement>(`input[name="${k}"]`)).type, 'password', k);
    }
    assert.match(el.textContent ?? '', /https:\/\/example\.test\/comments\/auth\/github\/callback/);
    assert.equal(el.querySelectorAll('.form-hint').length, 1, 'only the OAuth secret has a hint');
  });

  test('collectUpdates sends each toggle as true or false, and only the fields in the form', () => {
    const el = form(['enable_comments', 'show_exif', 'site_name'], { enable_comments: 'true', site_name: 'Mine' });
    assert.deepEqual(collectUpdates(el, ['enable_comments', 'show_exif', 'site_name', 'not_in_form']), {
      enable_comments: 'true', show_exif: 'false', site_name: 'Mine',
    });
  });
});
