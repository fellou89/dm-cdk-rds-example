# RDS certificate bundle

`rds-ca-bundle.pem` contains public RDS certificate authorities downloaded from
[AWS's trust store](https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem).
It contains no private keys or credentials. `make certificates` refreshes it.

The API build packages it with the Go executable. The API connects using
`sslmode=verify-full` and this bundle, checking the RDS certificate chain and
hostname. See [AWS RDS TLS documentation](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html).

Review certificate updates as source changes and rebuild/redeploy the API.
