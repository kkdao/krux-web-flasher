"""Stand-in for serial.tools.list_ports: the recorder always names the port."""


def grep(_pattern):
    return iter(())
