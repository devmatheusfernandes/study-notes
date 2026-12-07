import type { Metadata } from "next";
import { NoteScreen } from "@/components/content/note-screen";

export const metadata: Metadata = {
  title: "Nota — Study Notes",
};

/** The same screen as /notes/[id], without the app chrome — what the side dock frames. */
export default async function EmbeddedNotePage(props: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await props.params;
  const searchParams = await props.searchParams;
  const chapterParam = typeof searchParams?.chapter === "string" ? searchParams.chapter : undefined;
  const docParam = typeof searchParams?.doc === "string" ? searchParams.doc : undefined;
  return <NoteScreen id={id} chapterParam={chapterParam} docParam={docParam} embedded />;
}
