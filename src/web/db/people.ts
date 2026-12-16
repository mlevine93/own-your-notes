// The workspace's people, for Person properties. Fetched once per page load and shared by every
// database on screen; a failure (e.g. no workspace yet) just means no accounts to pick from.
import { useEffect, useState } from 'react';
import { api, type PersonInfo } from '../api';

let cache: Promise<PersonInfo[]> | null = null;
const load = () => (cache ??= api.people().then((list) => list.map(({ id, name, color }) => ({ id, name, color }))).catch(() => []));

/** Forget the list, e.g. after someone joins; the next use fetches it again. */
export function refreshPeople() {
  cache = null;
}

export function usePeople(): PersonInfo[] {
  const [list, setList] = useState<PersonInfo[]>([]);
  useEffect(() => {
    let alive = true;
    void load().then((l) => alive && setList(l));
    return () => {
      alive = false;
    };
  }, []);
  return list;
}

export const peopleMap = (list: PersonInfo[]) => new Map(list.map((p) => [p.id, p.name]));

let meCache: Promise<string | null> | null = null;
/**
 * The signed-in person's user id, for the "Me" filter. Before accounts are turned on everyone
 * using the server is its one owner account.
 */
export function useMe(): string | null {
  const [me, setMe] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    meCache ??= api.session().then((s) => s.me?.id ?? (s.accounts ? null : OWNER_ID)).catch(() => null);
    void meCache.then((id) => alive && setMe(id));
    return () => {
      alive = false;
    };
  }, []);
  return me;
}
/** The account every install starts with (schema.ts). */
export const OWNER_ID = 'owner';
