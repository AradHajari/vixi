from hermes_node.coders.entry import fast

if (code := fast()) is None:
    from hermes_node.cli import main
    code = main()
raise SystemExit(code)
