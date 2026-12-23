.PHONY: help install build migrator api-binary certificates generate check list synth diff deploy browser-config browser-install browser-build serve require-component

DATABASE_MODE ?= owned
COMPONENT ?=

help:
	@printf '%s\n' \
	  'make install                                      Install CDK dependencies' \
	  'make build                                        Package the Go Lambdas' \
	  'make generate                                     Regenerate sqlc models' \
	  'make check                                        Go tests, TS, template checks' \
	  'make list DATABASE_MODE=owned                      List deployable components' \
	  'make synth COMPONENT=network DATABASE_MODE=owned    Inspect a template' \
	  'make diff COMPONENT=network DATABASE_MODE=owned     Review changes' \
	  'make deploy COMPONENT=network DATABASE_MODE=owned   Deploy ONLY this component' \
	  'Components: network, database, migrations, users, auth, api, data-access' \
	  'Shared mode starts with migrations; follow docs/02-deploy-step-by-step.md' \
	  'Aurora mode ends with data-access; follow docs/05-aurora-data-api.md' \
	  'make browser-install browser-build                 Bundle SDK for Aurora browser' \
	  'make browser-config DATABASE_MODE=owned            Read deployment output files' \
	  'make serve                                        Open http://localhost:8080/'

install:
	npm --prefix .cdk ci

certificates:
	curl --fail --silent --show-error --location https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem --output certs/rds-ca-bundle.pem

build: migrator api-binary
migrator:
	./scripts/build-migrator.sh
api-binary:
	./scripts/build-api.sh
generate:
	sqlc generate
check: build
	go test ./...
	npm --prefix .cdk run build
	npm --prefix .cdk test

list: build
	npm --prefix .cdk run cdk -- ls -c databaseMode=$(DATABASE_MODE)

# Requiring one component makes the tutorial's deployment steps explicit.
require-component:
	@case "$(DATABASE_MODE)" in owned|shared|aurora) ;; *) echo 'DATABASE_MODE must be owned, shared, or aurora' >&2; exit 1;; esac
	@case "$(COMPONENT)" in network|database|migrations|users|auth|api|data-access) ;; *) echo 'Set a valid COMPONENT; run make help' >&2; exit 1;; esac
	@if [ "$(DATABASE_MODE)" = shared ]; then case "$(COMPONENT)" in network|database) echo 'Shared mode starts at migrations; infrastructure already exists' >&2; exit 1;; esac; fi
	@if [ "$(DATABASE_MODE)" = aurora ] && [ "$(COMPONENT)" = api ]; then echo 'Aurora uses COMPONENT=data-access instead of api' >&2; exit 1; fi
	@if [ "$(DATABASE_MODE)" != aurora ] && [ "$(COMPONENT)" = data-access ]; then echo 'data-access requires DATABASE_MODE=aurora' >&2; exit 1; fi

synth: require-component build
	npm --prefix .cdk run cdk -- synth $(COMPONENT) --exclusively -c databaseMode=$(DATABASE_MODE)
diff: require-component build
	npm --prefix .cdk run cdk -- diff $(COMPONENT) --exclusively -c databaseMode=$(DATABASE_MODE)
deploy: require-component build
	npm --prefix .cdk run cdk -- deploy $(COMPONENT) --exclusively -c databaseMode=$(DATABASE_MODE) --outputs-file outputs-$(DATABASE_MODE)-$(COMPONENT).json

browser-config:
	python3 scripts/browser-config.py --mode $(DATABASE_MODE)
browser-install:
	npm --prefix web ci
browser-build:
	npm --prefix web run build
serve:
	python3 -m http.server 8080 --bind 127.0.0.1 --directory web
