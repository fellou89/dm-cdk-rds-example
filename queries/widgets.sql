-- name: CreateWidget :one
INSERT INTO public.widgets (name) VALUES ($1) RETURNING *;

-- name: GetWidget :one
SELECT * FROM public.widgets WHERE id = $1;

-- name: ListWidgets :many
SELECT * FROM public.widgets ORDER BY created_at, id LIMIT 100;
