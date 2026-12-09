-- =====================================================================
-- DUO TRADER — Atualização de Segurança (SQL Editor do Supabase)
-- 1. Troque 'SEU_EMAIL_AQUI@gmail.com' pelo seu e-mail real de ADM.
-- 2. Cole tudo no SQL Editor do Supabase e clique em RUN.
-- 3. Em Authentication -> Email, garanta que "Email" (OTP) esteja ativo.
-- =====================================================================

-- 1) Lista de e-mails autorizados como ADM (ninguém fora desta lista vira ADM)
create table if not exists public.admin_allowed_emails (
    email text primary key,
    created_at timestamptz not null default now()
);

alter table public.admin_allowed_emails enable row level security;

-- TROQUE AQUI pelo e-mail que vai receber o código aleatório do ADM:
insert into public.admin_allowed_emails (email)
values (lower(trim('SEU_EMAIL_AQUI@gmail.com')))
on conflict (email) do nothing;

-- 2) Confere no servidor se o e-mail digitado pode receber código ADM
create or replace function public.is_authorized_adm_email(p_email text)
returns boolean
language sql
security definer
set search_path = public
as $$
    select exists (
        select 1
        from public.admin_allowed_emails a
        where lower(trim(a.email)) = lower(trim(coalesce(p_email, '')))
    );
$$;

revoke all on function public.is_authorized_adm_email(text) from public;
grant execute on function public.is_authorized_adm_email(text) to anon, authenticated;

-- 3) Confere no servidor se o JWT logado via código de e-mail pertence a um ADM
create or replace function public.verify_adm_jwt()
returns boolean
language sql
security definer
set search_path = public
as $$
    select coalesce(auth.role(), '') = 'authenticated'
       and exists (
           select 1
           from public.admin_allowed_emails a
           where lower(trim(a.email)) = lower(trim(coalesce(auth.jwt() ->> 'email', '')))
       );
$$;

revoke all on function public.verify_adm_jwt() from public;
grant execute on function public.verify_adm_jwt() to anon, authenticated;

-- 4) Cadastro de novo assinante em estado PENDENTE (só libera quando ADM aprovar)
create or replace function public.register_subscriber_pending(
    p_email text,
    p_name text,
    p_whatsapp text,
    p_plan text,
    p_fingerprint text,
    p_password text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_digits text := regexp_replace(coalesce(p_whatsapp, ''), '\D', '', 'g');
    v_tbl text;
begin
    perform public.register_subscriber_v2(
        p_email,
        p_name,
        v_digits,
        p_plan,
        p_fingerprint,
        p_password
    );

    select c.table_name
      into v_tbl
      from information_schema.columns c
     where c.table_schema = 'public'
       and c.column_name in ('whatsapp', 'status', 'expires_at')
     group by c.table_name
    having count(distinct c.column_name) = 3
     limit 1;

    if v_tbl is not null then
        execute format(
            'update public.%I set status = %L, expires_at = now() where regexp_replace(coalesce(whatsapp, ''''), ''\D'', '''', ''g'') = $1',
            v_tbl,
            'pending'
        ) using v_digits;
    end if;

    return jsonb_build_object('ok', true, 'status', 'pending', 'whatsapp', v_digits);
end;
$$;

revoke all on function public.register_subscriber_pending(text, text, text, text, text, text) from public;
grant execute on function public.register_subscriber_pending(text, text, text, text, text, text) to anon, authenticated;
