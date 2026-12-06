import Link from "@vixi/ui/components/i18n/link";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("learn");
const P = "learn" as const;

export default function Learn() {
  return (
    <DocPage page={P}>
      <p><strong>Vixi for Education and its study and grading tools aren&apos;t in the current Vixi.</strong> There are no study sets, grading cards, classes or school accounts. Vixi is a general agent, so you can still learn and teach with it in chat: send your notes, slides or scans and ask for explanations, flashcards, quizzes or a study plan. Vixi is for people 16 and older.</p>

      <Sec page={P} id="examples">
        <h3>Students</h3>
        <ul>
          <li>&ldquo;Make flashcards from this lecture PDF.&rdquo;</li>
          <li>&ldquo;Quiz me on chapter 5. I have a test tomorrow.&rdquo;</li>
          <li>&ldquo;Don&apos;t tell me the answer, just give me a hint.&rdquo;</li>
          <li>&ldquo;Plot y = x² and y = 2x + 3.&rdquo;</li>
          <li>&ldquo;Make me a study plan for my exam on the 20th.&rdquo;</li>
        </ul>
        <h3>Teachers</h3>
        <ul>
          <li>&ldquo;Write a lesson plan and a worksheet on fractions, with an answer key.&rdquo;</li>
          <li>&ldquo;Suggest scores for these worksheets with this rubric. I&apos;ll check them.&rdquo;</li>
          <li>&ldquo;Differentiate this text for three reading levels.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="students">
        <Table label="Studying with Vixi today" head={["What", "In the current Vixi"]} rows={[
          ["Study sets", "Not built in. Send your files and ask for notes, cards or a quiz in the chat."],
          ["Notes", "Summaries of your material, in the chat or as a file"],
          ["Flashcards", "In the chat, or with spaced repetition through the optional Memento Flashcards skill"],
          ["Quizzes and practice tests", "In the chat, by asking"],
          ["Study plans", "In the chat. If you connected Google Calendar, Vixi can add the sessions after you confirm"],
          ["Graphs", "Plots made with code, shown as images"],
          ["Math checks", "Vixi can check answers by running code"],
          ["Audio recaps", "Spoken summaries with text to speech"],
          ["Exports", "Notes and quizzes written to files you can download"],
        ]} />
        <p>There are no fixed tutoring modes. Say how you want help, and ask Vixi to remember it:</p>
        <ul>
          <li><strong>Explain:</strong> clear explanations and worked steps.</li>
          <li><strong>Hints only:</strong> one step at a time, never the final answer.</li>
          <li><strong>Cram:</strong> fast recall rounds and quizzes up to exam day.</li>
        </ul>
        <p>See the <Link href="/docs/user-guide/skills/optional/productivity/productivity-memento-flashcards">Memento Flashcards</Link> skill and <Link href="/docs/user-guide/features/code-execution">code execution</Link>.</p>
      </Sec>

      <Sec page={P} id="teachers">
        <p>Teachers can ask for lesson plans, worksheets with answer keys, quizzes and tests, rubrics, exit tickets, versions for different levels, parent emails and report card comments, in the chat or as files.</p>
        <h3>Grading</h3>
        <ol>
          <li>Send the work as files or photos.</li>
          <li>Agree the questions, points, expected answers and rubric with Vixi. Ask it to check math answer keys first.</li>
          <li>Vixi suggests a score per question, tied to the rubric, and writes feedback.</li>
          <li>You check every score and copy what you keep into your own gradebook.</li>
        </ol>
        <p>There is no Google Classroom or Canvas connection in the current Vixi, and no grading card.</p>
        <Note title="You decide every grade"><p>Vixi only suggests. Nothing goes to students unless you send it. Student work you share goes to the model provider like any chat, so follow your school&apos;s rules on student data.</p></Note>
      </Sec>

      <Sec page={P} id="schools">
        <p>Classes, rosters, join codes and school-wide policies aren&apos;t available in the current Vixi, on Vixi Cloud or on a self-hosted server. Each Vixi belongs to one person.</p>
      </Sec>

      <Sec page={P} id="school-safety">
        <p>The school safety rules of the earlier Vixi don&apos;t exist in the current one:</p>
        <ul>
          <li><strong>Content filter:</strong> there is no school content filter. Answers follow the model provider&apos;s own safety rules.</li>
          <li><strong>Children:</strong> Vixi is for people 16 and older. It has no accounts for younger students.</li>
          <li><strong>Browsing:</strong> you can turn off the web and browser tools for your own Vixi with <code>hermes tools</code>.</li>
        </ul>
        <p>You can see and delete what Vixi remembers, or turn memory off. See <Link href="/docs/user-guide/features/memory">Persistent memory</Link>.</p>
      </Sec>

      <Sec page={P} id="limits">
        <ul>
          <li>Vixi can make mistakes in explanations and scores. Check its work, especially before you give grades.</li>
          <li>Study plans go to your calendar only if you connected one.</li>
        </ul>
        <p>Related: <Link href="/docs/user-guide/features/tools">Tools</Link>, <Link href="/docs/user-guide/features/memory">Persistent memory</Link>.</p>
      </Sec>
    </DocPage>
  );
}
