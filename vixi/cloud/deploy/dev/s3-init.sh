#!/bin/sh
# Dev only (compose.dev.yaml dev-s3): the private diagnostics bucket.
awslocal s3 mb s3://vixi-diagnostics
