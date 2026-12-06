import Link from "@vixi/ui/components/i18n/link";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("media");
const P = "media" as const;

export default function Media() {
  return (
    <DocPage page={P}>
      <p>The new Vixi doesn&apos;t have the old built-in catalog for movies, music and books, or its in-app player and reader. You can still ask Vixi to find free, legal works on the web and download them for you, and it has a few media tools of its own: YouTube transcripts, image generation, speech, and Spotify control with a plugin.</p>

      <Sec page={P} id="examples">
        <ul>
          <li>&ldquo;Find a public domain copy of The Time Machine and download the EPUB.&rdquo;</li>
          <li>&ldquo;Summarize this YouTube video.&rdquo;</li>
          <li>&ldquo;Make an image of a lighthouse at dusk for my slide.&rdquo;</li>
          <li>&ldquo;Read this article aloud.&rdquo;</li>
          <li>&ldquo;Where can I stream this new film?&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="how-it-works">
        <ol>
          <li>Vixi searches the web and reads the pages it finds.</li>
          <li>When a file is free to download, it fetches it with its terminal and sends it to you in the chat.</li>
          <li>For YouTube, the youtube-content skill gets the transcript, then summarizes it or turns it into notes.</li>
          <li>With the Spotify plugin, Vixi can search Spotify and control playback on your devices.</li>
        </ol>
        <p>In the web and desktop apps, supported audio and video play in the chat, and other files download. See <Link href="/docs/files">Files</Link>.</p>
      </Sec>

      <Sec page={P} id="sources">
        <Table label="Where Vixi looks" head={["Source", "What"]} rows={[
          ["Web search", "Whatever your search provider finds. Firecrawl by default; others include DuckDuckGo, Brave and SearXNG."],
          ["YouTube", "Transcripts, with the youtube-content skill"],
          ["Spotify", "Search and playback, with the optional spotify plugin and your own Spotify developer app"],
          ["Image generation", "FAL.ai by default, with your own key"],
          ["Speech", "Text to speech with Edge TTS by default, free and with no key"],
        ]} />
        <p>Vixi has no list of approved catalogs. It finds what your search finds, so the license of each result is for you to check.</p>
      </Sec>

      <Sec page={P} id="copyright">
        <p>Ask for works that are in the public domain or openly licensed, or for files you already own. Vixi doesn&apos;t check licenses for you.</p>
        <p>For films, music and books under copyright, ask Vixi where to watch, listen or buy them legally.</p>
        <Note title="Check licenses yourself"><p>Anyone can upload to sites like the Internet Archive, so a file marked public domain may not be. Check the license before you reuse a work.</p></Note>
      </Sec>

      <Sec page={P} id="limits">
        <ul>
          <li>Downloads are saved where your Vixi runs and use its storage.</li>
          <li>Spotify playback control needs Spotify Premium and the Spotify app open on one of your devices.</li>
          <li>Image generation and some voices cost money with their providers.</li>
          <li>Stop a long download like any other command, with <code>/stop</code>.</li>
        </ul>
      </Sec>
    </DocPage>
  );
}
