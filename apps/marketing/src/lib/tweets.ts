export interface Tweet {
  readonly handle: string;
  readonly link: string;
  readonly content: string;
  readonly excerpt?: string;
}

export const tweets: ReadonlyArray<Tweet> = [];
