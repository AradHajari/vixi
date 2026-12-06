"use client";
import { createContext, useContext, useEffect } from "react";

/** Set by the study overlay: closes it (back to the same chat). */
export const StudyCloseContext = createContext<(() => void) | null>(null);

/** Inside a study overlay: closes it. Outside: null. */
export function useStudyClose(): (() => void) | null {
  return useContext(StudyCloseContext);
}

/** Lets the content name the overlay: the sheet header shows the object's own title ("Photosynthesis deck") instead of
 * the generic kind ("Flashcards"), so there is one header, not a header and a title row. No-op outside an overlay. */
export const StudyTitleContext = createContext<((title: string | null) => void) | null>(null);
export function useStudyTitle(title: string | null | undefined) {
  const set = useContext(StudyTitleContext);
  useEffect(() => { set?.(title || null); }, [set, title]);
  return !!set;
}
