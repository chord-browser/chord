import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeEntities, kindOf, parsePreview, readableText, summaryPrompt } from '../src/shared/preview.ts';

const PAGE = `<!doctype html><html><head><meta charset="utf-8">
<title>Fallback title</title>
<meta property="og:title" content="Le torri di Bologna &amp; dintorni">
<meta name="description" content="Una guida &#8212; breve">
<meta property='og:image' content='/img/torri.jpg'>
<meta property="og:site_name" content="Guide">
<script>var x = "<p>not text</p>";</script></head>
<body><nav>Home · Menu</nav><article><h1>Le due torri</h1><p>La Garisenda pende.</p><p>L&#39;Asinelli è alta 97 metri.</p></article><footer>© 2026</footer></body></html>`;

test('a page reads as title, description, image, site and text', () => {
  const p = parsePreview('https://example.org/x', 'https://www.example.org/torri', PAGE);
  assert.equal(p.title, 'Le torri di Bologna & dintorni');
  assert.equal(p.description, 'Una guida — breve');
  assert.equal(p.image, 'https://www.example.org/img/torri.jpg');
  assert.equal(p.site, 'Guide');
  assert.equal(p.text, "Le due torri\nLa Garisenda pende.\nL'Asinelli è alta 97 metri.");
  assert.ok(summaryPrompt(p).includes('Garisenda'));
});

test('missing meta falls back to <title> and the host; http images are dropped', () => {
  const p = parsePreview('http://a.example/', 'http://www.a.example/', '<html><head><title> Hello\n world </title><meta property="og:image" content="http://a.example/i.png"></head><body><p>Hi</p></body></html>');
  assert.equal(p.title, 'Hello world');
  assert.equal(p.site, 'a.example');
  assert.equal(p.image, '');
});

test('scripts, styles and navigation are not text', () => {
  const t = readableText('<body><script>alert(1)</script><style>p{}</style><nav>Menu</nav><p>Body &lt;ok&gt;</p></body>');
  assert.equal(t, 'Body <ok>');
});

test('entities and content types', () => {
  assert.equal(decodeEntities('&eacute;&#x1F600;&bogus;'), 'é😀&bogus;');
  assert.equal(kindOf('text/html; charset=utf-8'), 'page');
  assert.equal(kindOf('application/pdf'), 'PDF');
  assert.equal(kindOf('image/png'), 'image');
});
