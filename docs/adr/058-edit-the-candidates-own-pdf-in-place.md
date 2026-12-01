# ADR-058: Edit the candidate's own PDF in place

Status: Accepted by the owner's direction 2026-11-07; released to development 2026-11-08 (native resume
r3 with the source-read IAM entry on, document parser v11 and processor v17 from one receipt, Gateway
v148); live acceptance on the owner's account pending
Date: 2026-11-07

Amends [ADR-051](051-style-preserving-generated-resume.md) decision 3 ("the original file is never
edited or copied") for the original PDF only.

## Context

[ADR-051](051-style-preserving-generated-resume.md) redraws the tailored resume with the standard
PDF fonts. Compared with the owner's own resume it loses the typeface (Calibri becomes Arial),
bold labels that Word simulates, square bullet glyphs, icons, images, sidebars, link annotations and
exact spacing, and a resume with columns or a sidebar falls back to plain text. On 2026-11-07 the
owner asked for the opposite: the generated PDF must never change the aesthetics of the candidate's
own PDF; only the values change, to cater the resume to the job. [ADR-050](050-generate-then-apply-flow.md)
still holds: tailoring keeps, moves or omits the candidate's own lines and adds nothing.

## Decisions

1. **The candidate's own PDF is the page.** When the original PDF is at hand and was written one
   `q ... Q` block per piece of text (Word, Google Docs, LibreOffice and Pages exports), the page's
   content stream is edited, not redrawn. A block of text for a line the tailoring left out is
   dropped; a kept line moves by a translation (`1 0 0 1 0 dy cm`) to the baseline it now has; the
   text is written in the new reading order so a reader that follows the file (a text extractor, an
   applicant tracking system) sees what the page shows. Rules, underlines and icons belong to the line
   whose band they sit in and move or go with it; a rule between lines keeps its distance from the
   nearest kept line above it; backgrounds, sidebars and any large graphic stay where they are. Fonts,
   colors, images, spacing and bullets are therefore the candidate's own, byte for byte.
2. **A new file, built from a whitelist.** The result is written by `pdf-lib` as a NEW document from
   only what the rewritten pages reach: content, `Font`, `XObject`, `ExtGState`, `ColorSpace` and
   `ProcSet` resources, and link annotations rebuilt from scratch for `http`, `https` and `mailto`
   addresses (moved with their line, dropped with it). Metadata, outlines, forms, scripts and
   actions, embedded files, the structure tree, thumbnails and every other page key are not carried
   over. A Form XObject, pattern, Type 3 font or any key on the deny list stops the edit.
3. **Anything unusual falls back, never fails.** The editor throws one error type. Unsupported means
   a content filter other than Flate, text in a Form XObject or pattern, text moves the editor does not
   follow (`Td`, `T*`), rotation, a crop box that is not the media box, a line that cannot be matched
   to exactly one source line, a graphic that cannot be placed, an edit that needs text on another
   page, an output over 300 KB (the API's resume file ceiling) or more than 10 pages. The fallback
   order is original-edit, then the ADR-051 redraw, then plain text. The reported method is only a
   word (`original_page`, `styled`, `plain`).
4. **Verified like every other rendering.** The edited file is re-parsed by the hardened parser and
   its characters must equal the intended blocks, in order, before it is used; a mismatch uses the
   next fallback. The content hash that binds a packet is unchanged.
5. **Bounded hostile input.** The content stream is read with a bounded inflate (3 MB, 600,000
   tokens, 200,000 operations, nesting 32, 6,000 operands per operation) and a tokenizer that never
   interprets fonts or draws. The original is at most 600 KB. The editor runs only in the isolated
   native generation process with no network, SQL or object capability.
6. **The original reaches that process through the existing source RPC.** The owner-authenticated
   source RPC gains one optional field, `originalPdfBase64`, validated with the closed-key validator:
   canonical base64, at most 600 KB decoded, `%PDF-` header, and its SHA-256 must equal the base
   document's recorded source hash, so it can only be the file that was parsed. A reader in the
   source Lambda applies the parser's checks (clean malware-scan tag, exact object version, KMS key,
   recorded metadata, size, digest) and leaves the field out on any doubt; generation never fails
   because the original could not be used. The reader is off unless
   `NATIVE_RESUME_ORIGINAL_PDF_ENABLED=true` is set on the source Lambda.
7. **Columns and sidebars are reading zones.** Where a page's reading order jumps back up, the parser
   starts a new zone and records it on the line (`layout.zone`, from 1; the first zone carries none, so
   a single-flow page is unchanged). Zones are laid out one at a time: a kept line keeps its gap after
   the line before it in its own zone, the first kept line of a zone keeps the zone's first baseline,
   and a tailoring that would move text from one zone to another is unsupported. A page with a zone is
   never redrawn from layout (the redraw would tangle the columns); it is edited in place or drawn
   plain. A page that jumps back up more than 32 times is drawn without layout.
8. **Wrappers are opened, and state is respected.** Some exporters put a whole page or column in one
   `q ... Q` that only sets a clip, with a self-contained `q ... Q` per text run inside, and small
   filled shapes drawn by the wrapper itself. Such a wrapper's head, glue and tail stay where they
   are and each child and shape becomes a unit. A wrapper that changes the matrix or shows text
   itself is not opened. Every unit records the colors and clip it inherits where it stands; a unit of
   text may be written into another place in the stream only where that state is identical, and
   otherwise the edit is unsupported. Text that belongs to no line is blank space (the parser reads
   every visible character as part of a line), so it keeps its place in the stream.
9. **Google Docs (Skia) exports.** The most common source of a candidate's PDF writes one page-level
   `cm` that flips the page, one scaled `q ... Q` per line (sometimes per block of lines) and positions text
   with `Tm` plus `Td`. The editor folds the page-level matrix into every unit (positions are measured through
   it; a move is written in that space, so up on the page is down in the flipped space), follows `Td` and
   `TD` through the text line matrix and takes the position of shown text, treats a block that holds
   several lines as one unit when every line in it is treated the same way (otherwise unsupported), and
   ignores blank runs on a baseline no line has. A matrix that rotates or skews the page is not followed.
   Found on the owner's own resumes, which fell back with `AMBIGUOUS_GRAPHIC` until this was added.
10. **A document parsed before layout capture has no layout.** Parsed copies made by earlier parsers carry
    no layout, so generation has nothing to edit or redraw and uses plain text; the candidate uploads
    again. Existing uploads must not be assumed to carry layout.

## Consequences

- Candidates whose resume is a Word-style PDF, single flow or with columns and a sidebar, get their own
  typography, icons, images and layout back. Other exports fall back to the ADR-051 redraw.
- **Security-gate change, approved by the owner 2026-11-07.** The source Lambda today may read only
  `normalized/*/*/*/resume.json` and denies every other object read. Using the original needs an
  exact allow entry for `quarantine/*/source` (`s3:GetObjectVersion`, `s3:GetObjectVersionTagging`),
  the same prefix added to the `NoOtherObjectReads` deny's allow-list, and the flag above. Without it
  nothing changes. It is the module variable `original_pdf_enabled` (default off, per release in the
  development environment); with it off the policy and environment are unchanged and the owner handler
  never gains an object read.
- The original PDF, which holds the same personal data as its text plus fonts, images and metadata,
  is read once per generation, held in the memory-only native process with the resume, cleared with it,
  and never written anywhere or logged. No new data leaves the Documents boundary.
- Release order: Terraform (IAM and flag, merged), then a governed document parser and processor release
  (zones are recorded at parse time, from one receipt) and a native Lambda and image release (editor,
  reader, source validator, session). Resumes uploaded before the parser release carry no zones; the
  candidate uploads again to get them. The parser version string is unchanged, as for ADR-051: a new
  upload is a new document id and therefore a new normalized object key.
- The source Lambda reaches the bucket through the private S3 gateway endpoint, whose policy is an exact
  allow-list too. The IAM grant alone is not enough: the endpoint needs the same exact statement
  (`s3:GetObjectVersion` and `s3:GetObjectVersionTagging` on `quarantine/*/source` for the source role),
  added through `native_resume_original_pdf_buckets`. It was missed in the 2026-11-08 release, so the first
  live generation fell back (the reader leaves the original out on any failure, by design); found by reading
  the endpoint policy and fixed afterwards.
- Release record 2026-11-08: resume-r1 retired (its failure-retention queue stays), resume-r3 live for new
  work and resume-r2 stopped taking new work (its dispatch schedule is off). The r3 image is the amd64
  manifest `sha256:96d8f1a2224f4c5eaea63e174b6c3417904b45b2e7732fc8e0e8244c7e1b2e71` built from
  `763c9911`. Its ECR scan reports one Critical (`zlib` CVE-2026-4738) and one High (`musl`
  CVE-2026-107891) with no fixed version; the r2 image has the identical findings. The owner accepted
  them for development; rebuild when Alpine ships fixes. The r4 image (`fe0c1205`, amd64 manifest
  `sha256:f89a16f1379ccdaf1e9dafb73bfe4ec93567293915c26c3c86825db19c8ac00e`) has the same two findings.
- Migration image gate (owner decision 2026-11-09): the migration image shares the Alpine base, so its
  rescan shows the same two findings, which would have blocked migration 0019 (the purge of a replaced
  resume left the application's admission head unsealed). `publish-development-migration-image.ps1` and
  `operate-development-document-migration.ps1` both use `scripts/lib/migration-image-scan-gate.ps1`, which
  sets aside exactly these two id and severity pairs and still fails on any other High or Critical
  finding, an accepted id at a different severity, a findings list that does not account for the counts,
  or a paginated scan. Remove an entry when a fixed package exists.
- Findings and releases 2026-11-08 to 2026-11-10 (the first live tests fell back to a plain redraw three times,
  each for a different reason):
  1. The S3 gateway endpoint policy lacked the original-PDF read (fixed in #815).
  2. The candidate's Google Docs (Skia) export was not editable in place and the first parse had no layout
     (editor fixed in #816). Native image r4 (`fe0c1205`) replaced r3: resume-r2 was retired (its failure queue
     stays), r4 took new work and r3 stopped taking it.
  3. Replacing a resume purged the old one and its generations, which left the application's admission head
     unsealed, so every later request for that application failed after five attempts (fixed by Documents
     migration `0019_native_resume_purge_seals_epoch`, #817, applied to development 2026-11-10).
  4. The document release published parser version 11 but the processor kept invoking `document-parser:8`
     (`document_parser_invocation_qualified_arn`), so new uploads were stored without layout. It was repointed
     to `:11` on 2026-11-10 through a platform stage. A parser release is not live until that pin moves:
     check that the parser version's CloudWatch invocations are non-zero and that a fresh upload's stored
     document has layout.
  The native image smoke now runs a second scenario with a synthetic Google Docs style PDF and fails unless the
  delivered file is that original edited in place (it fails on the r3 image).
- The Lambda tailoring service keeps producing the ADR-051 redraw; it is not used when native
  preparation is on.

## Amendment 2026-12-01: new wording on the original page

The editor may now also replace the words of a bullet the model reworded
([ADR-059](059-live-generation-through-amazon-bedrock.md), amendment of 2026-12-01, decisions 16 and 17). The
text blocks of that bullet are not written; in the place of the first one the new words are drawn in plain page
coordinates (the matrix in force there is undone first, and every text setting is set inside one `q ... Q`), at the
baselines and left edges the bullet had. The font is the one that drew the original words when its `ToUnicode`
table covers the new wording, else the nearest standard font, which is added to the page's fonts as a plain Type 1
font. Everything in this record about what is kept, moved, dropped and never carried over is unchanged, and an
edit without new wording runs exactly the code it ran before.
