import Link from "@vixi/ui/components/i18n/link";
import { DocPage, Note, Sec, Table, docMetadata } from "@/components/docs/ui";

export const generateMetadata = docMetadata("learn");
const P = "learn" as const;

export default function Learn() {
  return (
    <DocPage page={P}>
      <p>Vixi helps students understand their own course material and get ready for exams, and helps teachers make materials and grade stacks of work. It all happens in chat: you send your notes, slides or scans, and Vixi turns them into study sets, flashcards, quizzes and plans, or drafts grades for a teacher to review. You don&apos;t need a school account to use it.</p>

      <Sec page={P} id="examples">
        <h3>Students</h3>
        <ul>
          <li>&ldquo;Make flashcards from this lecture PDF.&rdquo;</li>
          <li>&ldquo;Quiz me on chapter 5. I have a test tomorrow.&rdquo;</li>
          <li>&ldquo;Don&apos;t tell me the answer, just give me a hint.&rdquo;</li>
          <li>&ldquo;Graph y = x² and y = 2x + 3.&rdquo;</li>
          <li>&ldquo;Make me a study plan for my exam on the 20th.&rdquo;</li>
        </ul>
        <h3>Teachers</h3>
        <ul>
          <li>&ldquo;Write a lesson plan and a worksheet on fractions, with an answer key.&rdquo;</li>
          <li>&ldquo;Grade these scanned worksheets with this rubric.&rdquo;</li>
          <li>&ldquo;Grade what my class turned in on Google Classroom.&rdquo;</li>
          <li>&ldquo;Differentiate this text for three reading levels.&rdquo;</li>
        </ul>
      </Sec>

      <Sec page={P} id="students">
        <Table label="Study tools" head={["Tool", "What it does"]} rows={[
          ["Study sets", "Made from your files, a link or a topic. Notes, cards and quizzes cite where they came from."],
          ["Notes", "Summaries of your material"],
          ["Flashcards", "Scheduled with spaced repetition, so you review each card when you are about to forget it"],
          ["Quizzes and practice tests", "Several question types with feedback and explanations"],
          ["Study plans", "Topics ordered up to your exam date, and sessions added to a connected Google or Microsoft calendar after you confirm"],
          ["Graphs", "Interactive graphs in the chat, and static plots for documents"],
          ["Math checks", "Answers checked with a computer algebra system"],
          ["Audio recaps", "A spoken summary to listen to"],
          ["Exports", "PDFs of notes, cards and quizzes, with or without answers"],
        ]} />
        <p>Vixi tutors in one of three ways, and picks one from what you ask:</p>
        <ul>
          <li><strong>Explain:</strong> clear explanations and worked steps.</li>
          <li><strong>Socratic:</strong> hints one step at a time, never the final answer.</li>
          <li><strong>Cram:</strong> fast recall rounds, quizzes and a plan to exam day.</li>
        </ul>
        <p>A teacher&apos;s class or assignment can fix the mode, for example Socratic only.</p>
      </Sec>

      <Sec page={P} id="teachers">
        <p>Teachers can ask for lesson plans, worksheets with answer keys, quizzes and tests, rubrics, exit tickets, versions for different levels, parent emails and report card comments. Each can be exported.</p>
        <h3>Grading</h3>
        <ol>
          <li>Send the work as files, photos or one scan of the whole class. Vixi can split a class scan by student.</li>
          <li>Agree the questions, points, expected answers and rubric with Vixi. It checks math answer keys first.</li>
          <li>Vixi reads names, drafts a score per question with deductions tied to rubric items, and writes feedback.</li>
          <li>You review and approve in the grading card, then export a CSV or feedback PDFs.</li>
        </ol>
        <p>With a connected <Link href="/docs/integrations">Google Classroom or Canvas</Link> account, Vixi can list your courses, pull in the submissions, and send grades back after you approve them. Google Classroom only lets the app that created an assignment write its grades, so for other assignments you export a CSV instead.</p>
        <Note title="You decide every grade"><p>Vixi only drafts grades. Nothing goes back to students or your LMS until you approve it. On Vixi Cloud, AI grading needs a paid plan. On other plans Vixi still saves the batch so you can grade it by hand.</p></Note>
      </Sec>

      <Sec page={P} id="schools">
        <p>Classes, rosters, join codes and school-wide policies are part of Vixi for schools, which schools arrange with us. See <Link href="/for/schools">Vixi for schools</Link>. On a self-hosted server they are off unless the owner turns them on.</p>
      </Sec>

      <Sec page={P} id="school-safety">
        <p>Some accounts get extra safety rules, set by the platform and not changeable by the student:</p>
        <ul>
          <li><strong>Content filter:</strong> answers stay school-safe and age-appropriate. Schoolwork on hard topics is fine. Unsafe replies are replaced before they are shown.</li>
          <li><strong>Under 13:</strong> the content filter is always on, browsing is always off, and Vixi never asks for personal details.</li>
          <li><strong>Browsing off:</strong> web search, the browser, computer use and links in tools are blocked. Vixi answers from what it knows and the class material.</li>
        </ul>
        <p>An account counts as under 13 if the school says so or the person said so on their own profile. The stricter answer wins. A school can also turn the content filter on for all its students.</p>
        <p>The background memory writer is off for school accounts. See <Link href="/docs/memory#writing">Memory</Link>.</p>
      </Sec>

      <Sec page={P} id="limits">
        <ul>
          <li>Vixi can make mistakes in explanations and grading. Check its work, especially before you release grades.</li>
          <li>Study plans go to your calendar only if you connected a Google or Microsoft account.</li>
        </ul>
        <p>Related: <Link href="/docs/files">Files and documents</Link>, <Link href="/docs/memory">Memory</Link>.</p>
      </Sec>
    </DocPage>
  );
}
