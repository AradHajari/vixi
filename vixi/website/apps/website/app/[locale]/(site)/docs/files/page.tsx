import Link from "@vixi/ui/components/i18n/link";
import { Arrow, Box, Diagram } from "@/components/docs/diagram";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("files");
const P = "files" as const;

export default function Files() {
  return (
    <DocPage page={P}>
      <p>Send Vixi a file and it can read it, and look at it when it is an image. Vixi can also make new documents, spreadsheets, slides and charts, edit your Word, PowerPoint and Excel files, and send the result back to you in the chat.</p>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;Summarize this PDF and list the deadlines.&rdquo;</li>
          <li>&ldquo;What&apos;s on page 3 of the contract I sent earlier?&rdquo;</li>
          <li>&ldquo;Turn these notes into a 10-slide deck.&rdquo;</li>
          <li>&ldquo;Make a spreadsheet of these expenses with totals and a chart.&rdquo;</li>
          <li>&ldquo;Change the date in this Word document and keep everything else the same.&rdquo;</li>
          <li>&ldquo;Pull the tables out of this PDF into a spreadsheet.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="send-files">
        <p>Use the attach button, drag and drop, or paste. In the web app, each file can be up to 16 MiB. In a messaging app such as Telegram, send the file as you would to a person.</p>
        <Diagram id="files-flow-svg" title="How files move" h={200}
          desc="You attach a file. It is saved where your Vixi runs, Vixi reads or looks at it, and files Vixi makes come back to you in the chat, where you can preview or download them.">
          <Box x={10} y={20} w={150} h={70} t="You attach" s={["Any file type"]} />
          <Arrow d="M162 55H195" />
          <Box x={198} y={20} w={150} h={70} t="Your Vixi" s={["Saved where it runs"]} tone="k" />
          <Arrow d="M350 55H383" />
          <Box x={386} y={20} w={130} h={70} t="Vixi reads" s={["Text and images"]} tone="m" />
          <Arrow d="M518 55H535" />
          <Box x={538} y={20} w={132} h={70} t="Vixi makes" s={["Docs, sheets"]} tone="m" />
          <Arrow d="M604 92V125H274V128" />
          <Box x={150} y={130} w={248} h={56} t="In the chat" s={["Preview, download"]} />
        </Diagram>
        <p>When you send images, Vixi sees them directly if the model can see images. If it can&apos;t, a vision tool describes them. Other files are saved where Vixi runs, and it reads them with its file tools when it needs them, so you can ask about an attachment again later in the chat.</p>
      </Sec>

      <Sec page={P} id="reading">
        <Table label="What Vixi can read" head={["Kind", "What Vixi gets"]} rows={[
          ["PDF", "The text, page by page. Scanned pages have no text, so Vixi warns you and can read them with OCR."],
          ["Word, OpenDocument, RTF, EPUB", "The text and tables, as Markdown"],
          ["Excel, CSV, ODS", "Sheets as tables"],
          ["PowerPoint", "Slide text"],
          ["Images", "The image itself, or a description from a vision model"],
          ["Audio and voice messages", "A transcript, when speech-to-text is set up"],
          ["YouTube videos", "The transcript, with the youtube-content skill"],
          ["Archives", "Vixi can unpack them with its terminal and read what is inside"],
          ["Code, JSON, XML, YAML, email", "The text"],
          ["Notebooks and SQLite databases", "The notebook's cells, or each table with its first rows"],
        ]} />
        <p>For long files, Vixi reads a range at a time. Documents over 50 MB aren&apos;t converted.</p>
      </Sec>

      <Sec page={P} id="creating">
        <Table label="What Vixi can make" head={["Ask for", "Formats"]} rows={[
          ["Documents", "Word (DOCX) and PDF, with the microsoft-office and pdf skills, plus HTML and Markdown"],
          ["Slides", "PowerPoint (PPTX)"],
          ["Spreadsheets", "XLSX or CSV, with formulas and charts"],
          ["Charts and diagrams", "Images made with code, such as Python, or diagrams with the creative skills"],
          ["Archives", "Zip or tar, with its terminal"],
          ["Conversions", "What the tools on your Vixi can do, such as CSV to XLSX, PDF to text, or merging PDFs"],
          ["Pictures and speech", "An image from a description, with an image service such as FAL.ai, and spoken audio from text"],
        ]} />
        <p>Ask Vixi to check what it made before it gives it to you, for example the page count or the formula results.</p>
      </Sec>

      <Sec page={P} id="editing">
        <p>To change an existing Word, PowerPoint or Excel file, Vixi uses the microsoft-office skill, which edits the file itself so the formatting stays. It can replace text, fill templates, add tracked changes and comments, change slides and speaker notes, and set cells, formulas and sheets.</p>
        <p>Ask it to save a copy if you want to keep the original. Old <code>.doc</code>, <code>.ppt</code> and <code>.xls</code> files need converting first, which works when LibreOffice is installed where Vixi runs.</p>
      </Sec>

      <Sec page={P} id="sharing">
        <p>Files Vixi makes appear in the chat. In the web and desktop apps, images show inline, audio and video play, and you can preview or download other files. In a messaging app, Vixi sends them as attachments.</p>
        <p>The desktop app also has a file browser for the folder Vixi works in, and shows previews side by side with the chat.</p>
        <h3>Sharing with others</h3>
        <p>Vixi doesn&apos;t make public links to files. To share one, download it and send it yourself, or ask Vixi to put it somewhere you choose, such as Google Drive, when that account is connected.</p>
        <ul>
          <li>Files live in your Vixi&apos;s storage. On Vixi Cloud, it is backed up every day with your chats and memory.</li>
          <li>Deleting a file removes it from your Vixi. A backup can keep an older copy for a while.</li>
        </ul>
        <p>In <Link href="/docs/messaging">messaging apps</Link>, Vixi sends files as attachments. When Vixi runs on your computer through the <Link href="/docs/desktop">desktop app</Link>, it works with the files on that computer.</p>
      </Sec>

      <Sec page={P} id="limits">
        <ul>
          <li>In the web app, one attached file can be up to 16 MiB.</li>
          <li>Documents over 50 MB aren&apos;t converted to text.</li>
          <li>Scanned PDFs have no text layer, so they need OCR.</li>
          <li>Transcripts of audio need a speech-to-text service.</li>
        </ul>
        <Note title="Files are private to you"><p>Files are stored in your own Vixi. On Vixi Cloud, only your account can sign in to it.</p></Note>
        <p>Related: <Link href="/docs/user-guide/features/document-extraction">Document extraction</Link>, <Link href="/docs/user-guide/features/image-generation">Image generation</Link>, <Link href="/docs/privacy">Privacy and your data</Link>.</p>
      </Sec>
    </DocPage>
  );
}
