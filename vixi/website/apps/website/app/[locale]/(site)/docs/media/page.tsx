import Link from "@vixi/ui/components/i18n/link";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("media");
const P = "media" as const;

export default function Media() {
  return (
    <DocPage page={P}>
      <p>Vixi can find a movie, album, audiobook or book for you. When the work is free to share, because it is in the public domain or under an open license, Vixi downloads it to your workspace and plays or opens it in the app. When it is under copyright, Vixi shows where you can watch, listen to or read it legally instead.</p>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;Find me a classic silent comedy to watch tonight.&rdquo;</li>
          <li>&ldquo;Play a free audiobook of Pride and Prejudice.&rdquo;</li>
          <li>&ldquo;Get me an EPUB of The Time Machine.&rdquo;</li>
          <li>&ldquo;Find some Creative Commons music for a video.&rdquo;</li>
          <li>&ldquo;Where can I stream this new film?&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="how-it-works">
        <ol>
          <li>Vixi searches legal catalogs at once and lists the best matches with title, year, creator, size, source and license.</li>
          <li>You pick one, or Vixi takes a clear match.</li>
          <li>A download card appears in the chat right away with progress. Video and audio can start playing before the download finishes.</li>
          <li>When it is done, the file is in your <Link href="/docs/files">Files</Link>. Books open in the in-app EPUB or PDF reader.</li>
        </ol>
        <p>Vixi converts video and audio that some devices can&apos;t play, such as MKV or AVI, so it plays on phones and in Safari. Those formats play only after the download and conversion finish.</p>
      </Sec>

      <Sec page={P} id="sources">
        <Table label="Where Vixi looks" head={["Source", "What"]} rows={[
          ["Internet Archive", "Public domain films, cartoons, recordings and texts, and items with an open license"],
          ["Project Gutenberg and Standard Ebooks", "Public domain books"],
          ["Open Library", "Public scans of books"],
          ["LibriVox", "Public domain audiobooks"],
          ["Wikimedia Commons", "Openly licensed video and audio"],
          ["ccMixter and Jamendo", "Creative Commons music. Jamendo needs a key on the server."],
        ]} />
        <p>Each result carries its license, and the card shows the source and the credit line that an attribution license asks for.</p>
      </Sec>

      <Sec page={P} id="copyright">
        <p>Vixi only downloads works that are in the public domain, openly licensed, or files you supply. It never looks for pirated copies or torrents of copyrighted works, whatever the request.</p>
        <p>When a title is under copyright, Vixi shows a card with the cover, year, a short synopsis, a trailer you can load, and links to legal services. In the US, works published more than 95 years ago are public domain. Vixi also checks catalogs such as Wikidata to decide whether a work is still under copyright, and drops uploads that look like copies of a copyrighted title.</p>
        <Note title="Licenses are checked, not assumed"><p>An Internet Archive item is checked against its own details at download time, because anyone can upload to it. Vixi still can&apos;t guarantee every license claim is correct. Check the license before you reuse a work.</p></Note>
      </Sec>

      <Sec page={P} id="limits">
        <ul>
          <li>One download can be up to 16 GiB. Vixi stops when your workspace would have less than 2 GiB free.</li>
          <li>A download stops after 6 hours.</li>
          <li>Finished jobs are listed for 3 days. The file stays in Files until you delete it.</li>
          <li>Large Internet Archive items download over BitTorrent with the Archive&apos;s own web servers. Vixi doesn&apos;t seed them afterwards, and falls back to a direct download if that fails.</li>
          <li>You can cancel a download from its card or by asking Vixi.</li>
        </ul>
      </Sec>
    </DocPage>
  );
}
