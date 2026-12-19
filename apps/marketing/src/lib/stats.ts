const formatStars = (stars: number) =>
  stars < 1000 ? String(stars) : `${Math.floor(stars / 1000)}k+`;

async function fetchGithubStars(): Promise<string> {
  const releaseStars = Number(process.env.VIXI_GITHUB_STARS ?? process.env.T3CODE_GITHUB_STARS);
  if (Number.isInteger(releaseStars) && releaseStars > 0) return formatStars(releaseStars);
  const token = process.env.GITHUB_TOKEN;
  try {
    const response = await fetch("https://api.github.com/repos/AradHajari/vixi", {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) throw new Error(`GitHub API responded ${response.status}`);
    const { stargazers_count: stars } = (await response.json()) as { stargazers_count: number };
    return formatStars(stars);
  } catch (error) {
    console.warn("Could not fetch GitHub stars", error);
    return "MIT";
  }
}

export const MARKETING_STATS = {
  githubStars: await fetchGithubStars(),
  users: "open-source",
} as const;
