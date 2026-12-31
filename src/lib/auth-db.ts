import { callApi } from '@/lib/supabase';

/** Sign-in details live on the server. The app can set them and never read them back. */
export interface StaffAccess { staff_id: string; username: string | null }

export async function getStaffAccess(): Promise<StaffAccess[]> {
  const { data } = await callApi('/api/staff-access');
  return data || [];
}

/** Returns what went wrong, or null. */
export async function setStaffAccess(input: {
  staff_id?: string; pin?: string; username?: string; password?: string; active?: boolean;
}): Promise<string | null> {
  const { error } = await callApi('/api/staff-access', input);
  return error?.message ?? null;
}
