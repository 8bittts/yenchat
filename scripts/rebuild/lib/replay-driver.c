// Replay driver for the VT core comparison (`_docs/16-rebuild.md` → VT core
// replay). One source, compiled twice by scripts/rebuild/76-vt-replay.ts:
// against the official libghostty-vt release, and against the library the
// pinned engine builds from the generated mirror, whose exported names carry
// the `yen_` prefix (`-include` of a generated rename header maps them).
//
// Usage: replay-driver screen <ops file>   prints the terminal state as JSON
//        replay-driver keys <keys file>    prints the key encoder's bytes
//
// The ops file is "YRP1", u16 cols, u16 rows, then records:
//   'W' u32 len bytes   write bytes to the terminal
//   'R' u16 cols u16 rows   resize (cells of 10x20 pixels)
//   'L' u64 bytes       set the Kitty image storage limit
// The keys file is "YRK1", u32 count, then per event: u32 key, u16 mods,
// u16 consumed mods, u32 unshifted codepoint, u8 action, u8 utf8 length,
// utf8 bytes; then u32 config count and per config: u8 option-as-alt,
// u8 kitty flags, u8 cursor-key application, u8 alt-esc-prefix.
// Every value is little-endian. A malformed file exits 2; a library call that
// fails exits 3.

#include <ghostty/vt.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void die(int code, const char *what) {
  fprintf(stderr, "replay-driver: %s\n", what);
  exit(code);
}

// ---- input -------------------------------------------------------------

typedef struct {
  uint8_t *data;
  size_t len;
  size_t at;
} Input;

static Input read_file(const char *path) {
  FILE *f = fopen(path, "rb");
  if (!f) die(2, "cannot open input");
  Input in = {0};
  size_t cap = 1 << 16;
  in.data = malloc(cap);
  for (;;) {
    if (in.len == cap) {
      cap *= 2;
      in.data = realloc(in.data, cap);
    }
    size_t n = fread(in.data + in.len, 1, cap - in.len, f);
    if (n == 0) break;
    in.len += n;
  }
  fclose(f);
  return in;
}

static uint64_t take(Input *in, size_t width) {
  if (in->at + width > in->len) die(2, "truncated input");
  uint64_t v = 0;
  for (size_t i = 0; i < width; i++) v |= (uint64_t)in->data[in->at + i] << (8 * i);
  in->at += width;
  return v;
}

// ---- output ------------------------------------------------------------

static void put_str(const uint8_t *s, size_t n) {
  putchar('"');
  for (size_t i = 0; i < n; i++) {
    uint8_t c = s[i];
    if (c == '"' || c == '\\') printf("\\%c", c);
    else if (c < 0x20 || c == 0x7f) printf("\\u%04x", c);
    else putchar(c);
  }
  putchar('"');
}

static void put_cstr(const char *s) { put_str((const uint8_t *)s, strlen(s)); }

static void put_hex(const uint8_t *s, size_t n) {
  putchar('"');
  for (size_t i = 0; i < n; i++) printf("%02x", s[i]);
  putchar('"');
}

static size_t utf8_encode(uint32_t cp, uint8_t *out) {
  if (cp < 0x80) { out[0] = (uint8_t)cp; return 1; }
  if (cp < 0x800) { out[0] = 0xc0 | (cp >> 6); out[1] = 0x80 | (cp & 0x3f); return 2; }
  if (cp < 0x10000) {
    out[0] = 0xe0 | (cp >> 12); out[1] = 0x80 | ((cp >> 6) & 0x3f); out[2] = 0x80 | (cp & 0x3f);
    return 3;
  }
  out[0] = 0xf0 | (cp >> 18); out[1] = 0x80 | ((cp >> 12) & 0x3f);
  out[2] = 0x80 | ((cp >> 6) & 0x3f); out[3] = 0x80 | (cp & 0x3f);
  return 4;
}

// ---- effects -----------------------------------------------------------

typedef struct {
  uint8_t *bytes;
  size_t len, cap;
} Buf;

static void buf_add(Buf *b, const void *data, size_t n) {
  if (b->len + n > b->cap) {
    b->cap = (b->len + n) * 2 + 64;
    b->bytes = realloc(b->bytes, b->cap);
  }
  memcpy(b->bytes + b->len, data, n);
  b->len += n;
}

static void buf_str(Buf *b, const char *s) { buf_add(b, s, strlen(s)); }

static void buf_hex(Buf *b, const uint8_t *s, size_t n) {
  char two[3];
  for (size_t i = 0; i < n; i++) {
    snprintf(two, sizeof two, "%02x", s[i]);
    buf_add(b, two, 2);
  }
}

typedef struct {
  Buf replies;   // every byte the core writes back
  Buf events;    // one event per line
  GhosttyTerminal term;
} Record;

static void event(Record *r, const char *text) {
  buf_str(&r->events, text);
  buf_add(&r->events, "\n", 1);
}

static void on_write_pty(GhosttyTerminal t, void *ud, const uint8_t *d, size_t n) {
  (void)t;
  buf_add(&((Record *)ud)->replies, d, n);
}

static void on_bell(GhosttyTerminal t, void *ud) { (void)t; event(ud, "bell"); }

static void on_title_changed(GhosttyTerminal t, void *ud) {
  Record *r = ud;
  GhosttyString s = {0};
  ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_TITLE, &s);
  buf_str(&r->events, "title:");
  buf_hex(&r->events, s.ptr, s.len);
  buf_add(&r->events, "\n", 1);
}

static void on_pwd_changed(GhosttyTerminal t, void *ud) {
  Record *r = ud;
  GhosttyString s = {0};
  ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_PWD, &s);
  buf_str(&r->events, "pwd:");
  buf_hex(&r->events, s.ptr, s.len);
  buf_add(&r->events, "\n", 1);
}

static void on_render_hold(GhosttyTerminal t, void *ud, bool held) {
  (void)t;
  event(ud, held ? "render-hold:on" : "render-hold:off");
}

static void on_reset(GhosttyTerminal t, void *ud) { (void)t; event(ud, "reset"); }

static void on_unknown(GhosttyTerminal t, void *ud, const GhosttyTerminalUnknownSequence *s) {
  (void)t;
  Record *r = ud;
  const GhosttyString *c = s->tag == GHOSTTY_TERMINAL_UNKNOWN_SEQUENCE_OSC
                               ? &s->value.osc.content
                               : &s->value.apc.content;
  buf_str(&r->events, s->tag == GHOSTTY_TERMINAL_UNKNOWN_SEQUENCE_OSC ? "unknown-osc:" : "unknown-apc:");
  buf_hex(&r->events, c->ptr, c->len);
  buf_add(&r->events, "\n", 1);
}

static void on_clipboard_write(GhosttyTerminal t, void *ud, const GhosttyClipboardWrite *w) {
  (void)t;
  Record *r = ud;
  char head[64];
  snprintf(head, sizeof head, "clipboard-write:%d:%zu:", (int)w->location, w->contents_len);
  buf_str(&r->events, head);
  for (size_t i = 0; i < w->contents_len; i++) {
    buf_hex(&r->events, w->contents[i].mime.ptr, w->contents[i].mime.len);
    buf_add(&r->events, "=", 1);
    buf_hex(&r->events, w->contents[i].data.ptr, w->contents[i].data.len);
    buf_add(&r->events, ";", 1);
  }
  buf_add(&r->events, "\n", 1);
}

static void on_notification(GhosttyTerminal t, void *ud, const GhosttyTerminalDesktopNotification *n) {
  (void)t;
  Record *r = ud;
  buf_str(&r->events, "notify:");
  buf_hex(&r->events, n->title.ptr, n->title.len);
  buf_add(&r->events, ":", 1);
  buf_hex(&r->events, n->body.ptr, n->body.len);
  buf_add(&r->events, "\n", 1);
}

static void on_progress(GhosttyTerminal t, void *ud, const GhosttyTerminalProgressReport *p) {
  (void)t;
  char line[64];
  snprintf(line, sizeof line, "progress:%d:%d", (int)p->state, (int)p->progress);
  event(ud, line);
}

static void on_semantic_prompt(GhosttyTerminal t, void *ud, const GhosttyTerminalSemanticPrompt *p) {
  (void)t;
  char line[96];
  snprintf(line, sizeof line, "semantic-prompt:%d:%d:%d:%d", (int)p->kind, (int)p->prompt_kind,
           (int)p->has_exit_code, (int)p->exit_code);
  event(ud, line);
}

static void on_resize_window(GhosttyTerminal t, void *ud, const GhosttyTerminalResizeWindow *w) {
  (void)t;
  char line[96];
  snprintf(line, sizeof line, "resize-window:%d:%u:%u", (int)w->tag, w->value.grid.rows,
           w->value.grid.columns);
  event(ud, line);
}

// The host answers, fixed and equal for both cores: the reference app's
// captured identity (rebuild/rows/entry-identity.jsonl, EID-da1, EID-da2,
// EID-xtversion), a dark color scheme and an ENQ answer.
static bool on_device_attributes(GhosttyTerminal t, void *ud, GhosttyDeviceAttributes *a) {
  (void)t;
  event(ud, "query:device-attributes");
  memset(a, 0, sizeof *a);
  a->primary.conformance_level = 62;
  a->primary.features[0] = 22;
  a->primary.features[1] = 52;
  a->primary.num_features = 2;
  a->secondary.device_type = 1;
  a->secondary.firmware_version = 10;
  a->secondary.rom_cartridge = 0;
  a->tertiary.unit_id = 0;
  return true;
}

static const char XTVERSION[] = "yen 1.0.313";
static GhosttyString on_xtversion(GhosttyTerminal t, void *ud) {
  (void)t;
  event(ud, "query:xtversion");
  GhosttyString s = {(const uint8_t *)XTVERSION, sizeof XTVERSION - 1};
  return s;
}

static const char ENQ[] = "replay-enq";
static GhosttyString on_enquiry(GhosttyTerminal t, void *ud) {
  (void)t;
  event(ud, "query:enquiry");
  GhosttyString s = {(const uint8_t *)ENQ, sizeof ENQ - 1};
  return s;
}

static bool on_color_scheme(GhosttyTerminal t, void *ud, GhosttyColorScheme *out) {
  (void)t;
  event(ud, "query:color-scheme");
  *out = GHOSTTY_COLOR_SCHEME_DARK;
  return true;
}

static uint16_t g_cols, g_rows;
static bool on_size(GhosttyTerminal t, void *ud, GhosttySizeReportSize *out) {
  (void)t;
  event(ud, "query:size");
  memset(out, 0, sizeof *out);
  out->rows = g_rows;
  out->columns = g_cols;
  out->cell_width = 10;
  out->cell_height = 20;
  return true;
}

static void must(GhosttyResult r, const char *what) {
  if (r != GHOSTTY_SUCCESS) {
    fprintf(stderr, "replay-driver: %s returned %d\n", what, (int)r);
    exit(3);
  }
}

static void install(Record *r) {
  GhosttyTerminal t = r->term;
  must(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_USERDATA, r), "userdata");
  must(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_WRITE_PTY, (const void *)on_write_pty), "write_pty");
  must(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_BELL, (const void *)on_bell), "bell");
  must(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_TITLE_CHANGED, (const void *)on_title_changed), "title");
  must(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_PWD_CHANGED, (const void *)on_pwd_changed), "pwd");
  must(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_RENDER_HOLD, (const void *)on_render_hold), "hold");
  must(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_RESET, (const void *)on_reset), "reset");
  must(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_UNKNOWN_SEQUENCE, (const void *)on_unknown), "unknown");
  must(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_CLIPBOARD_WRITE, (const void *)on_clipboard_write), "clipboard");
  must(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_DESKTOP_NOTIFICATION, (const void *)on_notification), "notify");
  must(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_PROGRESS_REPORT, (const void *)on_progress), "progress");
  must(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_SEMANTIC_PROMPT, (const void *)on_semantic_prompt), "prompt");
  must(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_RESIZE_WINDOW, (const void *)on_resize_window), "resize-window");
  must(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_DEVICE_ATTRIBUTES, (const void *)on_device_attributes), "da");
  must(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_XTVERSION, (const void *)on_xtversion), "xtversion");
  must(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_ENQUIRY, (const void *)on_enquiry), "enquiry");
  must(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_COLOR_SCHEME, (const void *)on_color_scheme), "scheme");
  must(ghostty_terminal_set(t, GHOSTTY_TERMINAL_OPT_SIZE, (const void *)on_size), "size");
}

// ---- state dump --------------------------------------------------------

#define MAX_STYLES 512
#define MAX_LINKS 64
static GhosttyStyle styles[MAX_STYLES];
static size_t n_styles;
static char *links[MAX_LINKS];
static size_t n_links;

static size_t style_index(const GhosttyStyle *s) {
  for (size_t i = 0; i < n_styles; i++)
    if (memcmp(&styles[i], s, sizeof *s) == 0) return i;
  if (n_styles == MAX_STYLES) die(3, "too many styles");
  styles[n_styles] = *s;
  return n_styles++;
}

static size_t link_index(const uint8_t *uri, size_t n) {
  for (size_t i = 0; i < n_links; i++)
    if (strlen(links[i]) == n && memcmp(links[i], uri, n) == 0) return i;
  if (n_links == MAX_LINKS) die(3, "too many links");
  links[n_links] = calloc(n + 1, 1);
  memcpy(links[n_links], uri, n);
  return n_links++;
}

static void put_color(const GhosttyStyleColor *c) {
  if (c->tag == GHOSTTY_STYLE_COLOR_PALETTE) printf("\"p%u\"", c->value.palette);
  else if (c->tag == GHOSTTY_STYLE_COLOR_RGB)
    printf("\"#%02x%02x%02x\"", c->value.rgb.r, c->value.rgb.g, c->value.rgb.b);
  else printf("null");
}

// Zero the union bytes a tag does not use, so equal styles compare equal.
static void normalize_style(GhosttyStyle *s) {
  GhosttyStyleColor *cs[3] = {&s->fg_color, &s->bg_color, &s->underline_color};
  for (int i = 0; i < 3; i++) {
    GhosttyStyleColor c = {0};
    c.tag = cs[i]->tag;
    if (c.tag == GHOSTTY_STYLE_COLOR_PALETTE) c.value.palette = cs[i]->value.palette;
    if (c.tag == GHOSTTY_STYLE_COLOR_RGB) c.value.rgb = cs[i]->value.rgb;
    *cs[i] = c;
  }
  s->reserved = 0;
}

static void dump_cell(GhosttyTerminal t, uint16_t x, uint32_t y, bool *first) {
  GhosttyPoint p = {0};
  p.tag = GHOSTTY_POINT_TAG_SCREEN;
  p.value.coordinate.x = x;
  p.value.coordinate.y = y;
  GhosttyGridRef ref = {0};
  must(ghostty_terminal_grid_ref(t, p, &ref), "grid_ref");
  GhosttyCell cell = 0;
  must(ghostty_grid_ref_cell(&ref, &cell), "grid_ref_cell");
  uint32_t cp = 0;
  GhosttyCellWide wide = 0;
  bool has_link = false, prot = false;
  GhosttyCellSemanticContent sem = 0;
  GhosttyCellContentTag tag = 0;
  ghostty_cell_get(cell, GHOSTTY_CELL_DATA_CODEPOINT, &cp);
  ghostty_cell_get(cell, GHOSTTY_CELL_DATA_WIDE, &wide);
  ghostty_cell_get(cell, GHOSTTY_CELL_DATA_HAS_HYPERLINK, &has_link);
  ghostty_cell_get(cell, GHOSTTY_CELL_DATA_PROTECTED, &prot);
  ghostty_cell_get(cell, GHOSTTY_CELL_DATA_SEMANTIC_CONTENT, &sem);
  ghostty_cell_get(cell, GHOSTTY_CELL_DATA_CONTENT_TAG, &tag);
  GhosttyStyle style;
  ghostty_style_default(&style);
  ghostty_grid_ref_style(&ref, &style);
  normalize_style(&style);
  bool styled = !ghostty_style_is_default(&style);
  // Background-only cells keep their color in the cell, not in the style.
  uint8_t bg_palette = 0;
  GhosttyColorRgb bg_rgb = {0};
  bool bg_cell = tag == GHOSTTY_CELL_CONTENT_BG_COLOR_PALETTE || tag == GHOSTTY_CELL_CONTENT_BG_COLOR_RGB;
  if (tag == GHOSTTY_CELL_CONTENT_BG_COLOR_PALETTE) ghostty_cell_get(cell, GHOSTTY_CELL_DATA_COLOR_PALETTE, &bg_palette);
  if (tag == GHOSTTY_CELL_CONTENT_BG_COLOR_RGB) ghostty_cell_get(cell, GHOSTTY_CELL_DATA_COLOR_RGB, &bg_rgb);
  if (cp == 0 && wide == GHOSTTY_CELL_WIDE_NARROW && !styled && !has_link && !prot &&
      sem == GHOSTTY_CELL_SEMANTIC_OUTPUT && !bg_cell)
    return;
  uint8_t text[256];
  size_t tn = 0;
  if (cp != 0) tn += utf8_encode(cp, text + tn);
  if (tag == GHOSTTY_CELL_CONTENT_CODEPOINT_GRAPHEME) {
    uint32_t cps[32];
    size_t written = 0;
    if (ghostty_grid_ref_graphemes(&ref, cps, 32, &written) == GHOSTTY_SUCCESS) {
      // The first codepoint is the cell's own; the rest extend it.
      for (size_t i = 1; i < written && tn + 4 < sizeof text; i++) tn += utf8_encode(cps[i], text + tn);
    }
  }
  long link = -1;
  if (has_link) {
    uint8_t uri[1024];
    size_t un = 0;
    if (ghostty_grid_ref_hyperlink_uri(&ref, uri, sizeof uri, &un) == GHOSTTY_SUCCESS)
      link = (long)link_index(uri, un);
  }
  printf("%s[%u,", *first ? "" : ",", x);
  put_str(text, tn);
  printf(",%d,%zu,%ld,%d,%d,", (int)wide, styled ? style_index(&style) + 1 : 0, link, prot, (int)sem);
  if (tag == GHOSTTY_CELL_CONTENT_BG_COLOR_PALETTE) printf("\"p%u\"]", bg_palette);
  else if (tag == GHOSTTY_CELL_CONTENT_BG_COLOR_RGB) printf("\"#%02x%02x%02x\"]", bg_rgb.r, bg_rgb.g, bg_rgb.b);
  else printf("null]");
  *first = false;
}

static void dump_rows(GhosttyTerminal t) {
  size_t total = 0;
  uint16_t cols = 0;
  must(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_TOTAL_ROWS, &total), "total_rows");
  must(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_COLS, &cols), "cols");
  printf("\"rows\":[");
  for (uint32_t y = 0; y < total; y++) {
    GhosttyPoint p = {0};
    p.tag = GHOSTTY_POINT_TAG_SCREEN;
    p.value.coordinate.y = y;
    GhosttyGridRef ref = {0};
    must(ghostty_terminal_grid_ref(t, p, &ref), "row grid_ref");
    GhosttyRow row = 0;
    must(ghostty_grid_ref_row(&ref, &row), "grid_ref_row");
    bool wrap = false, cont = false;
    GhosttyRowSemanticPrompt sp = 0;
    ghostty_row_get(row, GHOSTTY_ROW_DATA_WRAP, &wrap);
    ghostty_row_get(row, GHOSTTY_ROW_DATA_WRAP_CONTINUATION, &cont);
    ghostty_row_get(row, GHOSTTY_ROW_DATA_SEMANTIC_PROMPT, &sp);
    printf("%s{\"f\":[%d,%d,%d],\"c\":[", y ? "," : "", wrap, cont, (int)sp);
    bool first = true;
    for (uint16_t x = 0; x < cols; x++) dump_cell(t, x, y, &first);
    printf("]}");
  }
  printf("]");
}

static const struct { uint16_t value; bool ansi; } MODES[] = {
    {4, true}, {20, true}, {1, false}, {3, false}, {5, false}, {6, false}, {7, false},
    {9, false}, {12, false}, {25, false}, {45, false}, {47, false}, {66, false}, {69, false},
    {1000, false}, {1002, false}, {1003, false}, {1004, false}, {1005, false}, {1006, false},
    {1007, false}, {1015, false}, {1016, false}, {1035, false}, {1036, false}, {1039, false},
    {1047, false}, {1048, false}, {1049, false}, {2004, false}, {2026, false}, {2027, false},
    {2031, false}, {2048, false},
};

static void dump_modes(GhosttyTerminal t) {
  printf("\"modes\":{");
  for (size_t i = 0; i < sizeof MODES / sizeof MODES[0]; i++) {
    GhosttyTerminalModeConfig m = {ghostty_mode_new(MODES[i].value, MODES[i].ansi), false};
    GhosttyResult r = ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_MODE, &m);
    printf("%s\"%s%u\":", i ? "," : "", MODES[i].ansi ? "" : "?", MODES[i].value);
    if (r == GHOSTTY_SUCCESS) printf("%d", m.value);
    else printf("\"r%d\"", (int)r);
  }
  printf("}");
}

static void put_rgb_data(GhosttyTerminal t, GhosttyTerminalData d) {
  GhosttyColorRgb c = {0};
  GhosttyResult r = ghostty_terminal_get(t, d, &c);
  if (r == GHOSTTY_SUCCESS) printf("\"#%02x%02x%02x\"", c.r, c.g, c.b);
  else printf("\"r%d\"", (int)r);
}

static void dump_kitty(GhosttyTerminal t) {
  GhosttyKittyGraphics g = NULL;
  GhosttyResult r = ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_KITTY_GRAPHICS, &g);
  printf("\"kitty\":");
  if (r != GHOSTTY_SUCCESS || !g) {
    printf("\"r%d\"", (int)r);
    return;
  }
  printf("{\"images\":[");
  bool first = true;
  for (uint32_t id = 1; id <= 64; id++) {
    GhosttyKittyGraphicsImage img = ghostty_kitty_graphics_image(g, id);
    if (!img) continue;
    uint32_t w = 0, h = 0, num = 0;
    int fmt = 0, comp = 0;
    ghostty_kitty_graphics_image_get(img, GHOSTTY_KITTY_GRAPHICS_IMAGE_DATA_WIDTH, &w);
    ghostty_kitty_graphics_image_get(img, GHOSTTY_KITTY_GRAPHICS_IMAGE_DATA_HEIGHT, &h);
    ghostty_kitty_graphics_image_get(img, GHOSTTY_KITTY_GRAPHICS_IMAGE_DATA_NUMBER, &num);
    ghostty_kitty_graphics_image_get(img, GHOSTTY_KITTY_GRAPHICS_IMAGE_DATA_FORMAT, &fmt);
    ghostty_kitty_graphics_image_get(img, GHOSTTY_KITTY_GRAPHICS_IMAGE_DATA_COMPRESSION, &comp);
    printf("%s[%u,%u,%u,%u,%d,%d]", first ? "" : ",", id, num, w, h, fmt, comp);
    first = false;
  }
  printf("],\"placements\":[");
  GhosttyKittyGraphicsPlacementIterator it = NULL;
  must(ghostty_kitty_graphics_placement_iterator_new(NULL, &it), "placement iterator");
  must(ghostty_kitty_graphics_get(g, GHOSTTY_KITTY_GRAPHICS_DATA_PLACEMENT_ITERATOR, &it), "placements");
  first = true;
  while (ghostty_kitty_graphics_placement_next(it)) {
    uint32_t image_id = 0, placement_id = 0, pcols = 0, prows = 0;
    int32_t z = 0, vc = 0, vr = 0;
    bool virt = false;
    ghostty_kitty_graphics_placement_get(it, GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_IMAGE_ID, &image_id);
    ghostty_kitty_graphics_placement_get(it, GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_PLACEMENT_ID, &placement_id);
    ghostty_kitty_graphics_placement_get(it, GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_IS_VIRTUAL, &virt);
    ghostty_kitty_graphics_placement_get(it, GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_Z, &z);
    GhosttyKittyGraphicsImage img = ghostty_kitty_graphics_image(g, image_id);
    if (img) {
      ghostty_kitty_graphics_placement_grid_size(it, img, t, &pcols, &prows);
      ghostty_kitty_graphics_placement_viewport_pos(it, img, t, &vc, &vr);
    }
    printf("%s[%u,%u,%d,%d,%u,%u,%d,%d]", first ? "" : ",", image_id, placement_id, virt, z, pcols, prows, vc, vr);
    first = false;
  }
  ghostty_kitty_graphics_placement_iterator_free(it);
  printf("]}");
}

static void dump_state(Record *rec) {
  GhosttyTerminal t = rec->term;
  uint16_t cols = 0, rows = 0, cx = 0, cy = 0;
  bool pending = false, visible = false, ground = false, perr = false;
  GhosttyTerminalScreen screen = 0;
  uint8_t kitty_flags = 0;
  bool mouse = false;
  size_t sb_rows = 0;
  GhosttyString title = {0}, pwd = {0};
  GhosttyStyle pen;
  ghostty_style_default(&pen);
  must(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_COLS, &cols), "cols");
  must(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_ROWS, &rows), "rows");
  must(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_CURSOR_X, &cx), "cx");
  must(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_CURSOR_Y, &cy), "cy");
  must(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_CURSOR_PENDING_WRAP, &pending), "pending");
  must(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_CURSOR_VISIBLE, &visible), "visible");
  must(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_ACTIVE_SCREEN, &screen), "screen");
  must(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_KITTY_KEYBOARD_FLAGS, &kitty_flags), "kitty flags");
  must(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_MOUSE_TRACKING, &mouse), "mouse");
  must(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_SCROLLBACK_ROWS, &sb_rows), "scrollback rows");
  must(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_CURSOR_SGR_STYLE, &pen), "pen");
  must(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_VT_GROUND, &ground), "ground");
  must(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_VT_PROCESSING_ERROR, &perr), "processing error");
  ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_TITLE, &title);
  ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_PWD, &pwd);
  normalize_style(&pen);
  printf("{\"size\":[%u,%u],\"cursor\":[%u,%u,%d,%d],\"screen\":%d,\"scrollback\":%zu,", cols, rows, cx, cy,
         pending, visible, (int)screen, sb_rows);
  printf("\"kitty_keyboard\":%u,\"mouse_tracking\":%d,\"ground\":%d,\"processing_error\":%d,\"title\":", kitty_flags,
         mouse, ground, perr);
  put_str(title.ptr, title.len);
  printf(",\"pwd\":");
  put_str(pwd.ptr, pwd.len);
  printf(",\"colors\":[");
  put_rgb_data(t, GHOSTTY_TERMINAL_DATA_COLOR_FOREGROUND);
  putchar(',');
  put_rgb_data(t, GHOSTTY_TERMINAL_DATA_COLOR_BACKGROUND);
  putchar(',');
  put_rgb_data(t, GHOSTTY_TERMINAL_DATA_COLOR_CURSOR);
  printf("],\"palette_default\":");
  GhosttyColorRgb palette[256], defaults[256];
  must(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_COLOR_PALETTE_DEFAULT, &defaults), "default palette");
  must(ghostty_terminal_get(t, GHOSTTY_TERMINAL_DATA_COLOR_PALETTE, &palette), "palette");
  put_hex((const uint8_t *)defaults, sizeof defaults);
  // Only the entries a stream changed.
  printf(",\"palette\":{");
  bool first_entry = true;
  for (int i = 0; i < 256; i++) {
    if (memcmp(&palette[i], &defaults[i], sizeof palette[i]) == 0) continue;
    printf("%s\"%d\":\"#%02x%02x%02x\"", first_entry ? "" : ",", i, palette[i].r, palette[i].g, palette[i].b);
    first_entry = false;
  }
  printf("},");
  dump_modes(t);
  putchar(',');
  dump_kitty(t);
  putchar(',');
  dump_rows(t);
  printf(",\"pen\":%zu,\"styles\":[", ghostty_style_is_default(&pen) ? 0 : style_index(&pen) + 1);
  for (size_t i = 0; i < n_styles; i++) {
    printf("%s[", i ? "," : "");
    put_color(&styles[i].fg_color);
    putchar(',');
    put_color(&styles[i].bg_color);
    putchar(',');
    put_color(&styles[i].underline_color);
    printf(",%u]", styles[i].flags);
  }
  printf("],\"links\":[");
  for (size_t i = 0; i < n_links; i++) {
    if (i) putchar(',');
    put_cstr(links[i]);
  }
  printf("],\"replies\":");
  put_hex(rec->replies.bytes ? rec->replies.bytes : (const uint8_t *)"", rec->replies.len);
  printf(",\"events\":");
  put_str(rec->events.bytes ? rec->events.bytes : (const uint8_t *)"", rec->events.len);
  printf("}\n");
}

static int run_screen(const char *path) {
  Input in = read_file(path);
  if (in.len < 8 || memcmp(in.data, "YRP1", 4) != 0) die(2, "not a YRP1 file");
  in.at = 4;
  g_cols = (uint16_t)take(&in, 2);
  g_rows = (uint16_t)take(&in, 2);
  Record rec = {0};
  must(ghostty_terminal_new(NULL, &rec.term, g_cols, g_rows), "terminal_new");
  must(ghostty_terminal_resize(rec.term, g_cols, g_rows, 10, 20), "initial resize");
  install(&rec);
  while (in.at < in.len) {
    uint8_t op = (uint8_t)take(&in, 1);
    if (op == 'W') {
      uint32_t n = (uint32_t)take(&in, 4);
      if (in.at + n > in.len) die(2, "truncated write");
      ghostty_terminal_vt_write(rec.term, in.data + in.at, n);
      in.at += n;
    } else if (op == 'R') {
      g_cols = (uint16_t)take(&in, 2);
      g_rows = (uint16_t)take(&in, 2);
      must(ghostty_terminal_resize(rec.term, g_cols, g_rows, 10, 20), "resize");
    } else if (op == 'L') {
      uint64_t limit = take(&in, 8);
      must(ghostty_terminal_set(rec.term, GHOSTTY_TERMINAL_OPT_KITTY_IMAGE_STORAGE_LIMIT, &limit), "storage limit");
    } else {
      die(2, "unknown op");
    }
  }
  dump_state(&rec);
  ghostty_terminal_free(rec.term);
  return 0;
}

// ---- key encoder --------------------------------------------------------

static int run_keys(const char *path) {
  Input in = read_file(path);
  if (in.len < 8 || memcmp(in.data, "YRK1", 4) != 0) die(2, "not a YRK1 file");
  in.at = 4;
  uint32_t n_events = (uint32_t)take(&in, 4);
  GhosttyKeyEvent *events = calloc(n_events ? n_events : 1, sizeof *events);
  uint8_t (*texts)[16] = calloc(n_events ? n_events : 1, 16);
  for (uint32_t i = 0; i < n_events; i++) {
    must(ghostty_key_event_new(NULL, &events[i]), "key_event_new");
    uint32_t key = (uint32_t)take(&in, 4);
    uint16_t mods = (uint16_t)take(&in, 2);
    uint16_t consumed = (uint16_t)take(&in, 2);
    uint32_t unshifted = (uint32_t)take(&in, 4);
    uint8_t action = (uint8_t)take(&in, 1);
    uint8_t tn = (uint8_t)take(&in, 1);
    if (tn > 15 || in.at + tn > in.len) die(2, "bad key text");
    memcpy(texts[i], in.data + in.at, tn);
    in.at += tn;
    must(ghostty_key_event_set_key(events[i], (GhosttyKey)key), "set_key");
    must(ghostty_key_event_set_mods(events[i], mods), "set_mods");
    must(ghostty_key_event_set_consumed_mods(events[i], consumed), "set_consumed");
    must(ghostty_key_event_set_unshifted_codepoint(events[i], unshifted), "set_unshifted");
    must(ghostty_key_event_set_action(events[i], (GhosttyKeyAction)action), "set_action");
    GhosttyString s = {texts[i], tn};
    must(ghostty_key_event_set_utf8(events[i], s), "set_utf8");
  }
  uint32_t n_configs = (uint32_t)take(&in, 4);
  printf("{\"configs\":[");
  for (uint32_t c = 0; c < n_configs; c++) {
    uint8_t opt_alt = (uint8_t)take(&in, 1);
    uint8_t kitty = (uint8_t)take(&in, 1);
    uint8_t cursor_app = (uint8_t)take(&in, 1);
    uint8_t esc_prefix = (uint8_t)take(&in, 1);
    GhosttyKeyEncoder enc = NULL;
    must(ghostty_key_encoder_new(NULL, &enc), "encoder_new");
    GhosttyOptionAsAlt alt = (GhosttyOptionAsAlt)opt_alt;
    bool ca = cursor_app != 0, ep = esc_prefix != 0;
    must(ghostty_key_encoder_set(enc, GHOSTTY_KEY_ENCODER_OPT_MACOS_OPTION_AS_ALT, &alt), "option_as_alt");
    must(ghostty_key_encoder_set(enc, GHOSTTY_KEY_ENCODER_OPT_KITTY_FLAGS, &kitty), "kitty_flags");
    must(ghostty_key_encoder_set(enc, GHOSTTY_KEY_ENCODER_OPT_CURSOR_KEY_APPLICATION, &ca), "cursor_app");
    must(ghostty_key_encoder_set(enc, GHOSTTY_KEY_ENCODER_OPT_ALT_ESC_PREFIX, &ep), "esc_prefix");
    printf("%s[", c ? "," : "");
    for (uint32_t i = 0; i < n_events; i++) {
      uint8_t out[128];
      size_t written = 0;
      GhosttyResult r = ghostty_key_encoder_encode(enc, events[i], out, sizeof out, &written);
      if (i) putchar(',');
      if (r == GHOSTTY_SUCCESS) put_hex(out, written);
      else printf("\"r%d\"", (int)r);
    }
    printf("]");
    ghostty_key_encoder_free(enc);
  }
  printf("]}\n");
  for (uint32_t i = 0; i < n_events; i++) ghostty_key_event_free(events[i]);
  return 0;
}

// ---- build facts ---------------------------------------------------------

static int run_info(void) {
  bool simd = false, kitty = false, tmux = false;
  GhosttyOptimizeMode opt = 0;
  GhosttyString version = {0};
  must(ghostty_build_info(GHOSTTY_BUILD_INFO_SIMD, &simd), "simd");
  must(ghostty_build_info(GHOSTTY_BUILD_INFO_KITTY_GRAPHICS, &kitty), "kitty");
  must(ghostty_build_info(GHOSTTY_BUILD_INFO_TMUX_CONTROL_MODE, &tmux), "tmux");
  must(ghostty_build_info(GHOSTTY_BUILD_INFO_OPTIMIZE, &opt), "optimize");
  must(ghostty_build_info(GHOSTTY_BUILD_INFO_VERSION_STRING, &version), "version");
  printf("{\"simd\":%d,\"kitty_graphics\":%d,\"tmux_control_mode\":%d,\"optimize\":%d,\"version\":", simd, kitty,
         tmux, (int)opt);
  put_str(version.ptr, version.len);
  printf("}\n");
  return 0;
}

int main(int argc, char **argv) {
  if (argc == 2 && strcmp(argv[1], "info") == 0) return run_info();
  if (argc != 3) die(2, "usage: replay-driver info | screen|keys <file>");
  if (strcmp(argv[1], "screen") == 0) return run_screen(argv[2]);
  if (strcmp(argv[1], "keys") == 0) return run_keys(argv[2]);
  die(2, "unknown mode");
  return 2;
}
