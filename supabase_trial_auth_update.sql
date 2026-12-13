-- DUO TRADER - Autenticação Obrigatória + Teste Gratuito de 7 Dias + Sessão Única (anti-burla e bloqueio de login simultâneo)
-- Execute este script no SQL Editor do projeto Supabase quando desejar reforço no servidor além do bloqueio em tempo real.

CREATE TABLE IF NOT EXISTS public.trial_accounts (
    email text PRIMARY KEY,
    name text NOT NULL,
    password_hash text NOT NULL,
    device_id text NOT NULL,
    started_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
    active_session_id text,
    last_heartbeat_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_trial_accounts_device_id ON public.trial_accounts (device_id);

ALTER TABLE public.trial_accounts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "trial_accounts_deny_direct" ON public.trial_accounts;
CREATE POLICY "trial_accounts_deny_direct"
    ON public.trial_accounts
    FOR ALL
    TO anon, authenticated
    USING (false)
    WITH CHECK (false);

CREATE OR REPLACE FUNCTION public.register_trial_account(
    p_name text,
    p_email text,
    p_password_hash text,
    p_device_id text,
    p_session_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_email text := lower(trim(coalesce(p_email, '')));
    v_name text := left(trim(coalesce(p_name, '')), 40);
    v_device text := trim(coalesce(p_device_id, ''));
    v_session text := trim(coalesce(p_session_id, ''));
    v_now timestamptz := now();
    v_existing public.trial_accounts%ROWTYPE;
    v_device_used public.trial_accounts%ROWTYPE;
BEGIN
    IF v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$' THEN
        RAISE EXCEPTION 'INVALID_EMAIL';
    END IF;
    IF length(trim(coalesce(p_password_hash, ''))) < 8 THEN
        RAISE EXCEPTION 'INVALID_PASSWORD';
    END IF;
    IF v_name = '' THEN
        v_name := split_part(v_email, '@', 1);
    END IF;

    SELECT * INTO v_existing FROM public.trial_accounts WHERE email = v_email;
    IF FOUND THEN
        IF v_existing.expires_at <= v_now THEN
            RAISE EXCEPTION 'TRIAL_EXPIRED';
        END IF;
        RAISE EXCEPTION 'EMAIL_ALREADY_EXISTS';
    END IF;

    IF v_device <> '' THEN
        SELECT * INTO v_device_used
        FROM public.trial_accounts
        WHERE device_id = v_device AND email <> v_email
        LIMIT 1;
        IF FOUND THEN
            RAISE EXCEPTION 'DEVICE_ALREADY_USED';
        END IF;
    END IF;

    INSERT INTO public.trial_accounts (
        email, name, password_hash, device_id, started_at, expires_at, active_session_id, last_heartbeat_at
    ) VALUES (
        v_email, v_name, p_password_hash, v_device, v_now, v_now + interval '7 days', v_session, v_now
    )
    RETURNING * INTO v_existing;

    RETURN jsonb_build_object(
        'email', v_existing.email,
        'name', v_existing.name,
        'started_at', v_existing.started_at,
        'expires_at', v_existing.expires_at,
        'session_id', v_existing.active_session_id
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.login_trial_account(
    p_email text,
    p_password_hash text,
    p_device_id text,
    p_session_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_email text := lower(trim(coalesce(p_email, '')));
    v_session text := trim(coalesce(p_session_id, ''));
    v_now timestamptz := now();
    v_acc public.trial_accounts%ROWTYPE;
BEGIN
    SELECT * INTO v_acc FROM public.trial_accounts WHERE email = v_email FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND';
    END IF;

    IF v_acc.password_hash <> coalesce(p_password_hash, '') THEN
        RAISE EXCEPTION 'INVALID_CREDENTIALS';
    END IF;

    IF v_acc.expires_at <= v_now THEN
        RAISE EXCEPTION 'TRIAL_EXPIRED';
    END IF;

    IF v_acc.active_session_id IS NOT NULL
       AND v_acc.active_session_id <> ''
       AND v_acc.active_session_id <> v_session
       AND v_acc.last_heartbeat_at IS NOT NULL
       AND v_acc.last_heartbeat_at > (v_now - interval '55 seconds') THEN
        RAISE EXCEPTION 'ALREADY_LOGGED_IN';
    END IF;

    UPDATE public.trial_accounts
    SET active_session_id = v_session,
        last_heartbeat_at = v_now
    WHERE email = v_email
    RETURNING * INTO v_acc;

    RETURN jsonb_build_object(
        'email', v_acc.email,
        'name', v_acc.name,
        'started_at', v_acc.started_at,
        'expires_at', v_acc.expires_at,
        'session_id', v_acc.active_session_id
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.heartbeat_trial_session(
    p_email text,
    p_session_id text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_email text := lower(trim(coalesce(p_email, '')));
BEGIN
    UPDATE public.trial_accounts
    SET last_heartbeat_at = now()
    WHERE email = v_email
      AND active_session_id = coalesce(p_session_id, '');
    RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.logout_trial_account(
    p_email text,
    p_session_id text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_email text := lower(trim(coalesce(p_email, '')));
BEGIN
    UPDATE public.trial_accounts
    SET active_session_id = NULL,
        last_heartbeat_at = NULL
    WHERE email = v_email
      AND (active_session_id = coalesce(p_session_id, '') OR coalesce(p_session_id, '') = '');
    RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.register_trial_account(text, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.login_trial_account(text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.heartbeat_trial_session(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.logout_trial_account(text, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.register_trial_account(text, text, text, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.login_trial_account(text, text, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.heartbeat_trial_session(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.logout_trial_account(text, text) TO anon, authenticated;
