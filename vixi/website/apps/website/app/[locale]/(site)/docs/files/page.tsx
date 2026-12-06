import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("files");
const P = "files" as const;

export default function Files() {
  return (
    <DocPage page={P}>
      <p>Send Vixi any file and it can read it, and look at it when it is an image, a scan or a slide. Vixi can also make new documents, spreadsheets, slides, charts and archives, edit your Office files without breaking their layout, and give you the result as a download or a link for someone without Vixi.</p>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;Summarize this PDF and list the deadlines.&rdquo;</li>
          <li>&ldquo;What&apos;s on page 3 of the contract I sent earlier?&rdquo;</li>
          <li>&ldquo;Turn these notes into a 10-slide deck.&rdquo;</li>
          <li>&ldquo;Make a spreadsheet of these expenses with totals and a chart.&rdquo;</li>
          <li>&ldquo;Change the date in this Word document and keep everything else the same.&rdquo;</li>
          <li>&ldquo;Give me a public link to the report that expires in a week.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="send-files">
        <p>Use the attach button, drag and drop, or paste. On a phone you can also take a photo or pick one. Files start uploading as soon as you pick them, and you can send once they finish. Large files upload in pieces and can resume.</p>
        <Diagram id="files-flow-svg" title="How files move" h={200}
          desc="You attach a file. It is stored in your workspace, Vixi reads or looks at it, and files Vixi makes come back to you as cards you can preview, download or share.">
          <Box x={10} y={20} w={150} h={70} t="You attach" s={["Any file type"]} />
          <Arrow d="M162 55H195" />
          <Box x={198} y={20} w={150} h={70} t="Your workspace" s={["Stored privately"]} tone="k" />
          <Arrow d="M350 55H383" />
          <Box x={386} y={20} w={130} h={70} t="Vixi reads" s={["Text and images"]} tone="m" />
          <Arrow d="M518 55H535" />
          <Box x={538} y={20} w={132} h={70} t="Vixi makes" s={["Docs, sheets"]} tone="m" />
          <Arrow d="M604 92V125H274V128" />
          <Box x={150} y={130} w={248} h={56} t="File card" s={["Preview, download, share"]} />
        </Diagram>
        <p>When you send images, Vixi sees them directly. For other files it gets a short text preview at once and opens the rest when it needs it. Files stay in your workspace, so you can ask about an attachment again later in the chat.</p>
      </Sec>

      <Sec page={P} id="reading">
        <Table label="What Vixi can read" head={["Kind", "What Vixi gets"]} rows={[
          ["PDF", "Text page by page and page images. Scanned pages are read with OCR."],
          ["Word, OpenDocument, RTF, EPUB", "Text and tables, and page images when needed"],
          ["Excel, CSV, ODS", "Sheets as tables, with formulas"],
          ["PowerPoint", "Slide text and speaker notes, and slide images when needed"],
          ["Images", "The image itself"],
          ["Audio and video", "Details and a transcript when speech-to-text is available. Video also gives key frames."],
          ["Archives", "A list of the files inside"],
          ["Code, JSON, XML, YAML, email", "The text"],
          ["3D models and fonts", "Stats and rendered views, or a glyph sample"],
        ]} />
        <p>For long files, Vixi reads a range of pages at a time.</p>
      </Sec>

      <Sec page={P} id="creating">
        <Table label="What Vixi can make" head={["Ask for", "Formats"]} rows={[
          ["Documents", "PDF, Word (DOCX), HTML, ODT, EPUB, Markdown"],
          ["Slides", "PowerPoint (PPTX)"],
          ["Spreadsheets", "XLSX, ODS or CSV, with formulas and charts"],
          ["Charts", "Bar, line, area, pie and scatter, as PNG, SVG, PDF or JPEG"],
          ["Archives", "Zip, tar.gz or 7z. It can also extract RAR."],
          ["Conversions", "Office to and from PDF, PDF to images or text, image formats including HEIC and AVIF, CSV to and from XLSX and JSON, audio and video, 3D meshes"],
          ["Pictures and speech", "An image from a description, and spoken audio from English text"],
        ]} />
        <p>Vixi checks what it made before it gives it to you, for example the slide titles, page count or formula results.</p>
      </Sec>

      <Sec page={P} id="editing">
        <p>To change an existing Word, PowerPoint or Excel file, Vixi edits it in place so the fonts, layout and branding stay. It can replace text, fill table cells, add or remove paragraphs, add, move, duplicate or delete slides and notes, set cells, add or remove rows and sheets, and rename sheets. Row changes keep formulas in step.</p>
        <p>If an edit would drop something it can&apos;t keep, such as a pivot table, Vixi stops and asks first. Ask it to save a copy if you want to keep the original. Old <code>.doc</code>, <code>.ppt</code> and <code>.xls</code> files are converted first.</p>
      </Sec>

      <Sec page={P} id="sharing">
        <p>Files Vixi makes appear in the chat as cards. Images show inline. Tap a card to preview it in the app: PDFs and Office files show as pages, and audio and video play. You can download or share from there.</p>
        <p>The <strong>Files</strong> page lists every file from every chat, with search, filters for files you sent or Vixi made, and a grid or list view. Deleting a file can be undone for one hour.</p>
        <h3>Public links</h3>
        <p>If you ask, Vixi can make a link that anyone can open without a Vixi account. The page shows the file&apos;s name and size, a preview for images, audio and video, and a download button.</p>
        <ul>
          <li>A link expires after 1, 7 or 30 days. The default is 7.</li>
          <li>A file can have up to 10 active links, and an account up to 200.</li>
          <li>Stop sharing at any time from the Files page, the file card, or by asking Vixi. Deleting the file also stops its links.</li>
          <li>Files from the secret store can&apos;t be shared by link.</li>
        </ul>
        <p>In <Link href="/docs/messaging">Telegram and WhatsApp</Link>, Vixi sends files as attachments instead. Vixi can also fetch a file from, or put a file on, a <Link href="/docs/computers">paired computer</Link>.</p>
      </Sec>

      <Sec page={P} id="limits">
        <ul>
          <li>One file can be up to 512 MiB. Uploads stop when your workspace is close to full.</li>
          <li>Empty files are refused.</li>
          <li>A message can carry up to 12 images for Vixi to see at once. Vixi can open the rest itself.</li>
          <li>Transcripts of audio and video need a speech-to-text service on the server.</li>
        </ul>
        <Note title="Files are private to you"><p>Files are stored in your own workspace. They are only reachable by others through a public link you made. Downloads are served so browsers can&apos;t run them as pages.</p></Note>
        <p>Related: <Link href="/docs/media">Movies, music and books</Link>, <Link href="/docs/learn">Learning and teaching</Link>, <Link href="/docs/privacy">Privacy and your data</Link>.</p>
      </Sec>
    </DocPage>
  );
}
